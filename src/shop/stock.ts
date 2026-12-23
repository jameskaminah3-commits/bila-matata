// src/shop/stock.ts
//
// The book's stock, with no gap for it to slip through:
//
//   - overnight: the shop is shut between the evening count and the next
//     morning's, so nothing should go. When this morning's count is less than
//     last night's (or than what the book expected, if the day wasn't closed),
//     the owners and managers are told at once, by item and at selling price;
//     it's in the day's "to explain" and the period's cost of stock. The
//     attendant isn't told: they count blind.
//
//   - online: each online menu item linked to a way of selling shows what's on
//     the shelf now, less what orders not yet in the book hold, so Zaina stops
//     offering it once it's gone and offers it again after a delivery.

import type { Business } from "../db/schema.ts";
import { inBusiness } from "../db/tenant.ts";
import { amount, ksh, tell } from "./notify.ts";
import { getDay, localDay } from "./store.ts";

const label = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** After a morning count: anything gone since last night is the owner's to know, once per change. */
export async function checkOvernight(business: Business, day: string, countedBy: string | null): Promise<string | null> {
  const view = await getDay(business.id, day);
  const gone = view.reckoning.items.filter((item) => (item.overnight ?? 0) > 0);
  // What was told, by the figures alone: the same count saved again, by anyone, isn't told twice.
  const key = gone.map((item) => `${item.id}:${item.lastNight}:${item.opening}`).join("|") || null;
  const fresh = await inBusiness(async (_db, client) => (await client.query(
    "update shop_days set overnight_told = $3 where business_id = $1 and day = $2 and overnight_told is distinct from $3 returning id",
    [business.id, day, key],
  )).rows.length > 0, business.id);
  if (!gone.length || !view.lastNight) return null;
  const since = view.lastNight.counted ? `last night's count (${label(view.lastNight.day)})` : `what the book expected at the end of ${label(view.lastNight.day)}, which wasn't closed`;
  const summary = `Morning count ${label(day)}${countedBy ? ` by ${countedBy}` : ""}, against ${since}: ${gone.map((item) =>
    `${item.name} ${amount(item.opening!)} ${item.unit} against ${amount(item.lastNight!)}, so ${amount(item.overnight!)} ${item.unit} gone${item.overnightMinor ? ` (${ksh(item.overnightMinor)})` : ""}`).join("; ")}. The shop was shut: ask who had the keys, and check for a delivery or waste not recorded.`;
  if (fresh) tell(business, { what: "overnight", day, summary, urgent: true });
  return summary;
}

type Line = { itemId: string; quantity: number };

/**
 * The online menu's stock from the book: for each linked item, what's on the
 * shelf now less what pending orders hold, in that item's own units. Returns
 * how many items changed.
 */
export async function pushStock(business: Business): Promise<number> {
  const links = await inBusiness(async (_db, client) => (await client.query(
    "select stock_item_id, uses, price_item_id from shop_sell_options where business_id = $1 and price_item_id is not null and stock_item_id is not null and uses > 0",
    [business.id],
  )).rows as Array<{ stock_item_id: string; uses: string; price_item_id: string }>, business.id);
  if (!links.length) return 0;
  const view = await getDay(business.id, localDay(business.timeZone));
  const onHand = new Map(view.reckoning.items.map((item) => [item.id, item.onHand]));
  return inBusiness(async (_db, client) => {
    // Locked first: an order being placed now waits for this, or is already counted below.
    await client.query("select id from price_items where business_id = $1 and id = any($2::uuid[]) for update", [business.id, links.map((link) => link.price_item_id)]);
    // Orders that hold stock but aren't in the book yet (waiting to be accepted or paid).
    const { rows: pending } = await client.query(
      `select o.lines from orders o join shop_books b on b.business_id = o.business_id
       where o.business_id = $1 and o.status not in ('cancelled', 'expired')
         and not exists (select 1 from shop_sales s where s.business_id = $1 and s.order_id = o.id)
         and (o.status in ('requested', 'awaiting_payment') or coalesce(o.confirmed_at, o.created_at) >= b.online_from)`,
      [business.id],
    );
    const byItem = new Map(links.map((link) => [link.price_item_id, link]));
    const held = new Map<string, number>();
    for (const line of pending.flatMap((row) => row.lines as Line[])) {
      const link = byItem.get(line.itemId);
      if (link) held.set(link.stock_item_id, (held.get(link.stock_item_id) ?? 0) + line.quantity * Number(link.uses));
    }
    let changed = 0;
    for (const link of links) {
      const hand = onHand.get(link.stock_item_id);
      if (hand === null || hand === undefined) continue;
      const left = Math.max(0, Math.floor((hand - (held.get(link.stock_item_id) ?? 0)) / Number(link.uses) + 1e-9));
      const { rowCount } = await client.query(
        "update price_items set stock_quantity = $3 where business_id = $1 and id = $2 and stock_quantity is distinct from $3",
        [business.id, link.price_item_id, Math.min(left, 1_000_000)],
      );
      changed += rowCount ?? 0;
    }
    return changed;
  }, business.id);
}
