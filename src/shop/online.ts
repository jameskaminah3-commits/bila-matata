// src/shop/online.ts
//
// What Zaina sells online, in the shop book. An order the business confirms
// (paid, accepted, or to be paid on delivery) becomes a sale in that day's
// book, with nobody typing it in:
//
//   - the day it was confirmed, or the next open day if that one is closed;
//   - each item linked to a way of selling (Set up → "Sold online as") takes
//     its stock off the shelf; anything not linked is in the money only;
//   - the money goes where it went: M-Pesa to the shop's own till joins the
//     till's total; paid through the payment link, it's in neither the drawer
//     nor the till; paid on delivery, it's "to collect" until the team marks
//     it cash or M-Pesa (the close asks);
//   - an order cancelled later cancels its sale; once the day is closed, the
//     managers are told instead (a reopen takes it out).
//
// It runs whenever the book is read and every minute, so it never waits on
// the orders' own code paths. Each order is brought in once (its own id is
// unique in the book).

import type { Business } from "../db/schema.ts";
import { shopBooksOn } from "../db/platform-scope.ts";
import { inBusiness } from "../db/tenant.ts";
import { everyBusiness } from "../businesses/registry.ts";
import { ksh, tell } from "./notify.ts";
import { paymentOf } from "./reckon.ts";
import { pushStock } from "./stock.ts";
import { addDays, getBook, openDay } from "./store.ts";

type OrderLine = { itemId: string; name: string; quantity: number; unitMinor: number; lineTotalMinor: number | null };

const paidQuery = `select method, sum(amount_minor) as amount, max(case when method = 'mpesa_code' then provider_reference when method = 'mpesa_express' then receipt end) as code
  from payments where business_id = $1 and order_id = $2 and status = 'succeeded' group by method`;

/** Brings the business's online orders into its book; returns how many came in. */
export async function syncOnline(business: Business): Promise<number> {
  if (!(await getBook(business.id)).enabled) return 0;
  const { rows: fresh } = await inBusiness((_db, client) => client.query(
    `select o.id from orders o join shop_books b on b.business_id = o.business_id
     where o.business_id = $1 and o.status in ('confirmed', 'out_for_delivery', 'ready_for_collection', 'completed')
       and coalesce(o.confirmed_at, o.created_at) >= b.online_from
       and not exists (select 1 from shop_sales s where s.business_id = $1 and s.order_id = o.id)
     order by coalesce(o.confirmed_at, o.created_at) limit 50`,
    [business.id],
  ), business.id);
  let added = 0;
  for (const { id } of fresh) if (await bookOrder(business, id)) added += 1;
  await settlePaid(business);
  await cancelGone(business);
  return added;
}

async function bookOrder(business: Business, orderId: string): Promise<boolean> {
  return inBusiness(async (_db, client) => {
    const { rows: [order] } = await client.query(
      `select id, reference, lines, total_minor, delivery_fee_minor, coalesce(confirmed_at, created_at) as at,
         to_char(coalesce(confirmed_at, created_at) at time zone $3, 'YYYY-MM-DD') as day
       from orders where business_id = $1 and id = $2`,
      [business.id, orderId, business.timeZone],
    );
    if (!order) return false;
    const { rows: paid } = await client.query(paidQuery, [business.id, orderId]);
    const { payment, code } = paymentOf(paid);

    // Taken at the counter already, with its M-Pesa code: that sale is this order.
    if (code) {
      const { rows: [counted] } = await client.query("select id from shop_sales where business_id = $1 and mpesa_code = $2 and voided_at is null and order_id is null", [business.id, code]);
      if (counted) {
        await client.query("update shop_sales set channel = 'online', order_id = $3, order_reference = $4 where business_id = $1 and id = $2", [business.id, counted.id, order.id, order.reference]);
        return true;
      }
    }

    // The day it was confirmed, or the next one still open.
    let day: string = order.day;
    for (let step = 0; step < 7; step += 1) {
      const { rows: [row] } = await client.query("select closed_at from shop_days where business_id = $1 and day = $2", [business.id, day]);
      if (!row?.closed_at) break;
      day = addDays(day, 1);
    }
    const row = await openDay(client, business.id, day);

    const lines = order.lines as OrderLine[];
    const { rows: options } = await client.query(
      "select id, stock_item_id, kind, unit, uses, price_item_id from shop_sell_options where business_id = $1 and price_item_id = any($2::uuid[])",
      [business.id, lines.map((line) => line.itemId).filter(Boolean)],
    );
    const byItem = new Map(options.map((option) => [option.price_item_id as string, option]));
    const priced = lines.filter((line) => line.quantity > 0).map((line) => {
      const option = byItem.get(line.itemId);
      const totalMinor = line.lineTotalMinor ?? line.unitMinor * line.quantity;
      const unitMinor = Math.round(totalMinor / line.quantity);
      return option
        ? { optionId: option.id, name: line.name, kind: option.kind, unit: option.unit, quantity: line.quantity, unitMinor, totalMinor, stockItemId: option.stock_item_id, stockUsed: option.stock_item_id ? line.quantity * Number(option.uses) : 0 }
        : { optionId: null, name: line.name, kind: "other", unit: "pc", quantity: line.quantity, unitMinor, totalMinor, stockItemId: null, stockUsed: 0 };
    });
    const fee = Number(order.delivery_fee_minor);
    if (fee > 0) priced.push({ optionId: null, name: "Delivery", kind: "other", unit: "trip", quantity: 1, unitMinor: fee, totalMinor: fee, stockItemId: null, stockUsed: 0 });
    const total = Number(order.total_minor);
    const gap = total - priced.reduce((sum, line) => sum + line.totalMinor, 0);
    if (gap > 0) priced.push({ optionId: null, name: "Price agreed on the order", kind: "other", unit: "order", quantity: 1, unitMinor: gap, totalMinor: gap, stockItemId: null, stockUsed: 0 });

    const usedCode = code ? (await client.query("select 1 from shop_sales where business_id = $1 and mpesa_code = $2 and voided_at is null", [business.id, code])).rows[0] : null;
    const { rows: [sale] } = await client.query(
      `insert into shop_sales (business_id, day_id, sold_by, sold_at, payment, mpesa_code, total_minor, client_ref, channel, order_id, order_reference)
       values ($1, $2, null, $3, $4, $5, $6, $7, 'online', $8, $9) on conflict do nothing returning id`,
      [business.id, row.id, order.at, payment, usedCode ? null : code, total, `order-${order.id}`, order.id, order.reference],
    );
    if (!sale) return false;
    for (const line of priced) {
      await client.query(
        `insert into shop_sale_lines (business_id, sale_id, sell_option_id, name, kind, unit, quantity, unit_price_minor, list_price_minor, total_minor, stock_item_id, stock_used)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11)`,
        [business.id, sale.id, line.optionId, line.name.slice(0, 120), line.kind, line.unit, line.quantity, line.unitMinor, line.totalMinor, line.stockItemId, line.stockUsed],
      );
    }
    return true;
  }, business.id);
}

/** An order paid on delivery that was later paid through its link: the book follows, while the day is open. */
async function settlePaid(business: Business): Promise<void> {
  await inBusiness(async (_db, client) => {
    const { rows } = await client.query(
      `select s.id, s.order_id from shop_sales s join shop_days d on d.id = s.day_id join orders o on o.business_id = s.business_id and o.id = s.order_id
       where s.business_id = $1 and s.payment = 'on_delivery' and s.voided_at is null and d.closed_at is null and o.total_minor > 0 and o.paid_minor >= o.total_minor`,
      [business.id],
    );
    for (const sale of rows) {
      const { rows: paid } = await client.query(paidQuery, [business.id, sale.order_id]);
      const { payment } = paymentOf(paid);
      if (payment !== "on_delivery") await client.query("update shop_sales set payment = $3 where business_id = $1 and id = $2", [business.id, sale.id, payment]);
    }
  }, business.id);
}

/** Cancelled orders leave the book; after the close, the managers are told once. */
async function cancelGone(business: Business): Promise<void> {
  const late = await inBusiness(async (_db, client) => {
    const { rows } = await client.query(
      `select s.id, s.order_reference, s.total_minor, d.closed_at, to_char(d.day, 'YYYY-MM-DD') as day
       from shop_sales s join shop_days d on d.id = s.day_id join orders o on o.business_id = s.business_id and o.id = s.order_id
       where s.business_id = $1 and s.channel = 'online' and s.sold_by is null and s.voided_at is null and o.status in ('cancelled', 'expired')
         and (d.closed_at is null or s.order_cancelled_at is null)`,
      [business.id],
    );
    const told: Array<{ day: string; reference: string; totalMinor: number }> = [];
    for (const sale of rows) {
      if (!sale.closed_at) {
        await client.query("update shop_sales set voided_at = now(), void_reason = $3 where business_id = $1 and id = $2", [business.id, sale.id, `Online order ${sale.order_reference} was cancelled`]);
      } else {
        await client.query("update shop_sales set order_cancelled_at = now() where business_id = $1 and id = $2", [business.id, sale.id]);
        told.push({ day: sale.day, reference: sale.order_reference, totalMinor: Number(sale.total_minor) });
      }
    }
    return told;
  }, business.id);
  for (const sale of late) {
    tell(business, { what: "voided", day: sale.day, urgent: false, summary: `Online order ${sale.reference} (${ksh(sale.totalMinor)}) was cancelled after ${sale.day} was closed, so it's still in that day's sales. Reopen the day to take it out.` });
  }
}

/** Every business with the book on: what came in online since the last look. */
export async function syncAllOnline(): Promise<number> {
  const on = await shopBooksOn();
  if (!on.size) return 0;
  let added = 0;
  for (const business of await everyBusiness()) {
    if (!on.has(business.id)) continue;
    try {
      added += await syncOnline(business);
      await pushStock(business);
    } catch (error) {
      console.error(`[shop] ${business.id} online orders:`, error);
    }
  }
  return added;
}

/** Before the book is read, and after it changes: every order in it, and the online menu's stock from the shelf. */
export async function freshen(business: Business): Promise<void> {
  try {
    if (!(await getBook(business.id)).enabled) return;
    await syncOnline(business);
    await pushStock(business);
  } catch (error) {
    console.error(`[shop] ${business.id} online orders and stock:`, error);
  }
}
