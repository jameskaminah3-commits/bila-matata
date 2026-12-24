// src/shop/store.ts
//
// The shop book in the database (migration 0055). Every query runs inside
// the business's own scope (inBusiness), so one business never reads
// another's book. The rules of the counter live here, not in the screens:
//   - a day is the business's own calendar day, in its time zone;
//   - attendants write today (and yesterday until it's closed); managers
//     may correct any recent day;
//   - a closed day changes only after a manager reopens it;
//   - the morning count is the attendant's until the first sale, then a manager's;
//   - a sale is never deleted: it's voided with a reason, and the owner hears;
//   - one M-Pesa code pays for one sale;
//   - prices come from the book, never from the screen, unless the way it's
//     sold is marked "price agreed at the counter" (wholesale);
//   - online orders come in by themselves (online.ts), on the day they're confirmed.

import type pg from "pg";
import { inBusiness } from "../db/tenant.ts";
import { priceLine, profitOf, qty, reckonDay, type DayInput, type DayReckoning, type Expense, type Move, type Sale, type SellOption, type StockItem } from "./reckon.ts";

export type Book = { enabled: boolean; openingFloatMinor: number; remindAt: string };
export type Catalog = { items: Array<StockItem & { active: boolean; position: number }>; options: Array<SellOption & { priceOpen: boolean; position: number; priceItemId: string | null }> };
export type Problem = { ok: false; status: number; error: string; message: string };
const problem = (status: number, error: string, message: string): Problem => ({ ok: false, status, error, message });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));

// ── Days ──

export function localDay(timeZone: string, at = new Date()): string {
  return at.toLocaleDateString("en-CA", { timeZone });
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export const MAX_DAYS_BACK = 92;

/** Attendants: today, and yesterday until it's closed (a close after midnight). Managers: the last 92 days. Null when allowed. */
export function dayRefusal(day: string, today: string, manager: boolean): string | null {
  if (!isDay(day)) return "That isn't a date (YYYY-MM-DD).";
  if (day > today) return "That day hasn't come yet.";
  const oldest = addDays(today, manager ? -MAX_DAYS_BACK : -1);
  if (day < oldest) return manager ? `Days older than ${MAX_DAYS_BACK} days can't be changed.` : "You can write today's book (and yesterday's, until it's closed). Ask a manager to correct an older day.";
  return null;
}

/** Online orders not yet confirmed (src/orders): once confirmed, each is a sale in the book (online.ts). */
export async function onlineWaiting(businessId: string): Promise<{ count: number; totalMinor: number }> {
  return inBusiness(async (_db, client) => {
    const { rows: [row] } = await client.query("select count(*)::int as count, coalesce(sum(total_minor), 0) as total from orders where business_id = $1 and status in ('requested', 'awaiting_payment')", [businessId]);
    return { count: row.count, totalMinor: Number(row.total) };
  }, businessId);
}

// ── The book's switch ──

export async function getBook(businessId: string): Promise<Book> {
  return inBusiness(async (_db, client) => {
    const { rows } = await client.query("select enabled, opening_float_minor, to_char(remind_at, 'HH24:MI') as remind_at from shop_books where business_id = $1", [businessId]);
    return rows[0] ? { enabled: rows[0].enabled, openingFloatMinor: Number(rows[0].opening_float_minor), remindAt: rows[0].remind_at } : { enabled: false, openingFloatMinor: 0, remindAt: "21:00" };
  }, businessId);
}

export async function setBook(businessId: string, change: { enabled?: boolean; openingFloatMinor?: number; remindAt?: string }): Promise<Book> {
  return inBusiness(async (_db, client) => {
    const { rows } = await client.query(
      `insert into shop_books (business_id, enabled, opening_float_minor, remind_at) values ($1, coalesce($2, false), coalesce($3, 0), coalesce($4::time, '21:00'))
       on conflict (business_id) do update set enabled = coalesce($2, shop_books.enabled), opening_float_minor = coalesce($3, shop_books.opening_float_minor),
         online_from = case when $2 is true and not shop_books.enabled then now() else shop_books.online_from end,
         remind_at = coalesce($4::time, shop_books.remind_at), updated_at = now()
       returning enabled, opening_float_minor, to_char(remind_at, 'HH24:MI') as remind_at`,
      [businessId, change.enabled ?? null, change.openingFloatMinor ?? null, change.remindAt ?? null],
    );
    return { enabled: rows[0].enabled, openingFloatMinor: Number(rows[0].opening_float_minor), remindAt: rows[0].remind_at };
  }, businessId);
}

// ── What it holds, and the ways it sells ──

async function catalogIn(client: pg.PoolClient, businessId: string): Promise<Catalog> {
  const [items, options] = await Promise.all([
    client.query("select id, name, unit, cost_minor, low_level, active, position from shop_stock_items where business_id = $1 order by position, created_at", [businessId]),
    client.query("select id, stock_item_id, name, kind, unit, price_minor, uses, price_open, active, position, price_item_id from shop_sell_options where business_id = $1 order by position, name", [businessId]),
  ]);
  return {
    items: items.rows.map((row) => ({ id: row.id, name: row.name, unit: row.unit, costMinor: num(row.cost_minor), lowLevel: num(row.low_level), active: row.active, position: row.position })),
    options: options.rows.map((row) => ({ id: row.id, stockItemId: row.stock_item_id, name: row.name, kind: row.kind, unit: row.unit, priceMinor: Number(row.price_minor), uses: Number(row.uses), priceOpen: row.price_open, active: row.active, position: row.position, priceItemId: row.price_item_id })),
  };
}

export async function getCatalog(businessId: string): Promise<Catalog> {
  return inBusiness((_db, client) => catalogIn(client, businessId), businessId);
}

export type ItemInput = { name: string; unit: string; costMinor: number | null; lowLevel: number | null; active: boolean; position: number };
export type OptionInput = { stockItemId: string | null; name: string; kind: string; unit: string; priceMinor: number; uses: number; priceOpen: boolean; active: boolean; position: number; priceItemId?: string | null };

export async function saveItem(businessId: string, input: ItemInput, id?: string): Promise<{ id: string } | null> {
  return inBusiness(async (_db, client) => {
    const { rows } = id
      ? await client.query("update shop_stock_items set name = $3, unit = $4, cost_minor = $5, low_level = $6, active = $7, position = $8 where business_id = $1 and id = $2 returning id", [businessId, id, input.name, input.unit, input.costMinor, input.lowLevel, input.active, input.position])
      : await client.query("insert into shop_stock_items (business_id, name, unit, cost_minor, low_level, active, position) values ($1, $2, $3, $4, $5, $6, $7) returning id", [businessId, input.name, input.unit, input.costMinor, input.lowLevel, input.active, input.position]);
    return rows[0] ? { id: rows[0].id } : null;
  }, businessId);
}

export async function saveOption(businessId: string, input: OptionInput, id?: string): Promise<{ id: string } | Problem | null> {
  return inBusiness(async (_db, client) => {
    if (input.stockItemId) {
      const { rows } = await client.query("select 1 from shop_stock_items where business_id = $1 and id = $2", [businessId, input.stockItemId]);
      if (!rows[0]) return problem(400, "invalid_item", "That stock item isn't in this book.");
    }
    if (input.priceItemId) {
      // The online menu item it is: this business's own, and one way of selling each.
      const { rows: [online] } = await client.query("select id from price_items where business_id = $1 and id = $2", [businessId, input.priceItemId]);
      if (!online) return problem(400, "invalid_online_item", "That isn't on this business's online menu.");
      const { rows: [taken] } = await client.query("select name from shop_sell_options where business_id = $1 and price_item_id = $2 and id is distinct from $3::uuid", [businessId, input.priceItemId, id ?? null]);
      if (taken) return problem(409, "online_item_taken", `That online item is already sold as "${taken.name}".`);
    }
    const values = [businessId, input.stockItemId, input.name, input.kind, input.unit, input.priceMinor, input.uses, input.priceOpen, input.active, input.position];
    // Left out, the link stays as it was.
    const link = input.priceItemId === undefined ? undefined : input.priceItemId;
    const { rows } = id
      ? await client.query(`update shop_sell_options set stock_item_id = $2, name = $3, kind = $4, unit = $5, price_minor = $6, uses = $7, price_open = $8, active = $9, position = $10${link === undefined ? "" : ", price_item_id = $12"} where business_id = $1 and id = $11 returning id`, link === undefined ? [...values, id] : [...values, id, link])
      : await client.query("insert into shop_sell_options (business_id, stock_item_id, name, kind, unit, price_minor, uses, price_open, active, position, price_item_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id", [...values, link ?? null]);
    return rows[0] ? { id: rows[0].id } : null;
  }, businessId);
}

// ── A day's records ──

type DayRow = { id: string; day: string; openingFloatMinor: number; closedAt: Date | null; closedBy: string | null; cashCountedMinor: number | null; tillReportedMinor: number | null; note: string | null };
const toDay = (row: any): DayRow => ({
  id: row.id, day: typeof row.day === "string" ? row.day : localDay("UTC", row.day), openingFloatMinor: Number(row.opening_float_minor),
  closedAt: row.closed_at, closedBy: row.closed_by, cashCountedMinor: num(row.cash_counted_minor), tillReportedMinor: num(row.till_reported_minor), note: row.note,
});
const DAY_COLUMNS = "id, to_char(day, 'YYYY-MM-DD') as day, opening_float_minor, closed_at, closed_by, cash_counted_minor, till_reported_minor, note";

async function findDay(client: pg.PoolClient, businessId: string, day: string): Promise<DayRow | null> {
  const { rows } = await client.query(`select ${DAY_COLUMNS} from shop_days where business_id = $1 and day = $2`, [businessId, day]);
  return rows[0] ? toDay(rows[0]) : null;
}

/** The day's row, made on first use with the book's float; locked, so two closes can't cross. */
export async function openDay(client: pg.PoolClient, businessId: string, day: string): Promise<DayRow> {
  await client.query(
    `insert into shop_days (business_id, day, opening_float_minor)
     values ($1, $2, coalesce((select opening_float_minor from shop_books where business_id = $1), 0))
     on conflict (business_id, day) do nothing`,
    [businessId, day],
  );
  const { rows } = await client.query(`select ${DAY_COLUMNS} from shop_days where business_id = $1 and day = $2 for update`, [businessId, day]);
  return toDay(rows[0]);
}

export type SaleView = { id: string; soldAt: Date; soldBy: string | null; soldByName: string | null; payment: Sale["payment"]; channel: "counter" | "online"; orderReference: string | null; orderCancelled: boolean; mpesaCode: string | null; customer: string | null; totalMinor: number; voided: boolean; voidReason: string | null; lines: Array<{ name: string; kind: string; unit: string; quantity: number; unitPriceMinor: number; listPriceMinor: number; totalMinor: number }> };
export type MoveView = Move & { id: string; supplier: string | null; note: string | null; recordedAt: Date; recordedByName: string | null };
export type ExpenseView = Expense & { id: string; note: string | null; recordedAt: Date; recordedByName: string | null };
export type DayView = {
  day: string;
  exists: boolean;
  closed: boolean;
  closedAt: Date | null;
  closedByName: string | null;
  note: string | null;
  counts: { opening: Record<string, number>; closing: Record<string, number> };
  sales: SaleView[];
  moves: MoveView[];
  expenses: ExpenseView[];
  reckoning: DayReckoning;
  people: Record<string, string>;
  /** The book's day before, that each item's "last night" comes from: counted at its close, or only expected. */
  lastNight: { day: string; counted: boolean } | null;
};

async function peopleIn(client: pg.PoolClient, businessId: string): Promise<Record<string, string>> {
  const { rows } = await client.query("select u.id, u.name from staff_memberships m join staff_users u on u.id = m.user_id where m.business_id = $1", [businessId]);
  return Object.fromEntries(rows.map((row) => [row.id, row.name]));
}

/** The book's day before this one (the last with any record, within two weeks). */
async function dayBefore(client: pg.PoolClient, businessId: string, day: string): Promise<DayRow | null> {
  const { rows } = await client.query(`select ${DAY_COLUMNS} from shop_days where business_id = $1 and day < $2 and day >= $2::date - 14 order by day desc limit 1`, [businessId, day]);
  return rows[0] ? toDay(rows[0]) : null;
}

/** Each item at the end of a day: its evening count, or what the book expected when it wasn't counted. */
const nightOf = (view: DayView): Night => ({
  day: view.day, closed: view.closed,
  stock: new Map(view.reckoning.items.flatMap((item) => (item.onHand === null ? [] : [[item.id, item.onHand] as [string, number]]))),
});
type Night = { day: string; closed: boolean; stock: Map<string, number> };

async function dayRecords(client: pg.PoolClient, businessId: string, row: DayRow | null, catalog: Catalog, dayText: string, people: Record<string, string>, night?: Night | null): Promise<{ input: DayInput; view: DayView }> {
  const empty = !row;
  const [counts, moves, sales, lines, expenses] = empty
    ? [{ rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }] as Array<{ rows: any[] }>
    : await Promise.all([
      client.query("select stock_item_id, kind, quantity from shop_counts where business_id = $1 and day_id = $2", [businessId, row!.id]),
      client.query("select id, stock_item_id, kind, quantity, cost_minor, paid_from, supplier, note, recorded_by, recorded_at from shop_moves where business_id = $1 and day_id = $2 order by recorded_at", [businessId, row!.id]),
      client.query("select id, sold_by, sold_at, payment, channel, order_reference, order_cancelled_at, mpesa_code, customer, total_minor, voided_at, void_reason from shop_sales where business_id = $1 and day_id = $2 order by sold_at desc", [businessId, row!.id]),
      client.query("select l.sale_id, l.name, l.kind, l.unit, l.quantity, l.unit_price_minor, l.list_price_minor, l.total_minor, l.stock_item_id, l.stock_used from shop_sale_lines l join shop_sales s on s.id = l.sale_id where l.business_id = $1 and s.day_id = $2", [businessId, row!.id]),
      client.query("select id, category, amount_minor, paid_from, note, recorded_by, recorded_at from shop_expenses where business_id = $1 and day_id = $2 order by recorded_at", [businessId, row!.id]),
    ]);
  const opening = new Map<string, number>();
  const closing = new Map<string, number>();
  for (const count of counts.rows) (count.kind === "opening" ? opening : closing).set(count.stock_item_id, Number(count.quantity));
  const linesBySale = new Map<string, any[]>();
  for (const line of lines.rows) linesBySale.set(line.sale_id, [...(linesBySale.get(line.sale_id) ?? []), line]);
  const saleViews: SaleView[] = sales.rows.map((sale) => ({
    id: sale.id, soldAt: sale.sold_at, soldBy: sale.sold_by, soldByName: sale.sold_by ? people[sale.sold_by] ?? null : null,
    payment: sale.payment, channel: sale.channel, orderReference: sale.order_reference, orderCancelled: sale.order_cancelled_at !== null, mpesaCode: sale.mpesa_code, customer: sale.customer, totalMinor: Number(sale.total_minor),
    voided: sale.voided_at !== null, voidReason: sale.void_reason,
    lines: (linesBySale.get(sale.id) ?? []).map((line) => ({ name: line.name, kind: line.kind, unit: line.unit, quantity: Number(line.quantity), unitPriceMinor: Number(line.unit_price_minor), listPriceMinor: Number(line.list_price_minor), totalMinor: Number(line.total_minor) })),
  }));
  const moveViews: MoveView[] = moves.rows.map((move) => ({ id: move.id, stockItemId: move.stock_item_id, kind: move.kind, quantity: Number(move.quantity), costMinor: num(move.cost_minor), paidFrom: move.paid_from, supplier: move.supplier, note: move.note, recordedAt: move.recorded_at, recordedByName: move.recorded_by ? people[move.recorded_by] ?? null : null }));
  const expenseViews: ExpenseView[] = expenses.rows.map((expense) => ({ id: expense.id, category: expense.category, amountMinor: Number(expense.amount_minor), paidFrom: expense.paid_from, note: expense.note, recordedAt: expense.recorded_at, recordedByName: expense.recorded_by ? people[expense.recorded_by] ?? null : null }));
  const input: DayInput = {
    items: catalog.items.filter((item) => item.active || opening.has(item.id) || closing.has(item.id)),
    options: catalog.options,
    opening, closing,
    closed: !!row?.closedAt,
    moves: moveViews,
    sales: saleViews.map((sale) => ({
      soldBy: sale.soldBy, payment: sale.payment, channel: sale.channel, totalMinor: sale.totalMinor, voided: sale.voided,
      lines: (linesBySale.get(sale.id) ?? []).map((line) => ({ stockItemId: line.stock_item_id, stockUsed: Number(line.stock_used), quantity: Number(line.quantity), totalMinor: Number(line.total_minor), unitPriceMinor: Number(line.unit_price_minor), listPriceMinor: Number(line.list_price_minor), kind: line.kind })),
    })),
    expenses: expenseViews,
    openingFloatMinor: row?.openingFloatMinor ?? 0,
    cashCountedMinor: row?.cashCountedMinor ?? null,
    tillReportedMinor: row?.tillReportedMinor ?? null,
    lastNight: night?.stock,
  };
  const view: DayView = {
    day: dayText, exists: !empty, closed: !!row?.closedAt, closedAt: row?.closedAt ?? null, closedByName: row?.closedBy ? people[row.closedBy] ?? null : null, note: row?.note ?? null,
    counts: { opening: Object.fromEntries(opening), closing: Object.fromEntries(closing) },
    sales: saleViews, moves: moveViews, expenses: expenseViews,
    reckoning: reckonDay(input),
    people,
    lastNight: night ? { day: night.day, counted: night.closed } : null,
  };
  return { input, view };
}

export async function getDay(businessId: string, day: string): Promise<DayView> {
  return inBusiness(async (_db, client) => {
    const [catalog, row, people] = await Promise.all([catalogIn(client, businessId), findDay(client, businessId, day), peopleIn(client, businessId)]);
    const before = await dayBefore(client, businessId, day);
    const night = before ? nightOf((await dayRecords(client, businessId, before, catalog, before.day, people)).view) : null;
    if (!row) {
      // Before the first record, the float it will open with.
      const { rows } = await client.query("select opening_float_minor from shop_books where business_id = $1", [businessId]);
      const view = (await dayRecords(client, businessId, null, catalog, day, people, night)).view;
      const float = Number(rows[0]?.opening_float_minor ?? 0);
      return { ...view, reckoning: { ...view.reckoning, cash: { ...view.reckoning.cash, floatMinor: float, expectedMinor: float } } };
    }
    return (await dayRecords(client, businessId, row, catalog, day, people, night)).view;
  }, businessId);
}

/** Writing to a day: refused once it's closed. */
async function writableDay(client: pg.PoolClient, businessId: string, day: string): Promise<DayRow | Problem> {
  const row = await openDay(client, businessId, day);
  if (row.closedAt) return problem(409, "day_closed", `${day} is closed. A manager can reopen it to change it.`);
  return row;
}

// ── Counts ──

/** A morning count taken after the day began: what was on the shelf then, and the morning it means. */
export type AddedBack = { itemId: string; counted: number; opening: number };

/**
 * Saves the morning or closing count. A first morning count for an item
 * that already has sales, deliveries or waste today was taken late (a
 * customer came first): it's the shelf now, so the morning is worked back
 * from it (counted + what left − what came in since), and addedBack says
 * so. A count already there and changed (a manager's correction) is the
 * morning as given.
 */
export async function saveCounts(businessId: string, day: string, kind: "opening" | "closing", counts: Array<{ itemId: string; quantity: number }>, userId: string, manager: boolean): Promise<{ ok: true; addedBack: AddedBack[] } | Problem> {
  return inBusiness(async (_db, client) => {
    const row = await writableDay(client, businessId, day);
    if ("ok" in row) return row;
    const { rows: known } = await client.query("select id from shop_stock_items where business_id = $1 and id = any($2::uuid[])", [businessId, counts.map((count) => count.itemId)]);
    if (known.length !== new Set(counts.map((count) => count.itemId)).size) return problem(400, "invalid_item", "One of those items isn't in this book.");
    if (kind === "opening" && !manager) {
      const { rows } = await client.query(
        `select 1 from shop_counts c where c.business_id = $1 and c.day_id = $2 and c.kind = 'opening' and c.stock_item_id = any($3::uuid[])
         and exists (select 1 from shop_sales s where s.business_id = $1 and s.day_id = $2)`,
        [businessId, row.id, counts.map((count) => count.itemId)],
      );
      if (rows[0]) return problem(403, "opening_locked", "Sales have started today, so the morning count can only be changed by a manager.");
    }
    const addedBack: AddedBack[] = [];
    const since = new Map<string, number>();
    if (kind === "opening") {
      const ids = counts.map((count) => count.itemId);
      const { rows: had } = await client.query<{ stock_item_id: string }>("select stock_item_id from shop_counts where business_id = $1 and day_id = $2 and kind = 'opening' and stock_item_id = any($3::uuid[])", [businessId, row.id, ids]);
      const fresh = ids.filter((id) => !had.some((count) => count.stock_item_id === id));
      if (fresh.length) {
        // What left the shelf, less what came in, since the day began: sales (not cancelled), waste, own use, deliveries.
        const { rows: moved } = await client.query<{ item: string; out: string }>(
          `select item, sum(out) as out from (
             select l.stock_item_id as item, l.stock_used as out from shop_sale_lines l join shop_sales s on s.id = l.sale_id
             where s.business_id = $1 and s.day_id = $2 and s.voided_at is null and l.stock_item_id = any($3::uuid[])
             union all
             select stock_item_id, case when kind = 'received' then -quantity else quantity end from shop_moves
             where business_id = $1 and day_id = $2 and stock_item_id = any($3::uuid[])
           ) m group by item`, [businessId, row.id, fresh]);
        for (const entry of moved) if (Number(entry.out) !== 0) since.set(entry.item, Number(entry.out));
      }
    }
    for (const count of counts) {
      const out = since.get(count.itemId);
      const quantity = out === undefined ? qty(count.quantity) : Math.max(0, qty(count.quantity + out));
      if (out !== undefined) addedBack.push({ itemId: count.itemId, counted: qty(count.quantity), opening: quantity });
      await client.query(
        `insert into shop_counts (business_id, day_id, stock_item_id, kind, quantity, counted_by) values ($1, $2, $3, $4, $5, $6)
         on conflict (day_id, stock_item_id, kind) do update set quantity = excluded.quantity, counted_by = excluded.counted_by, counted_at = now()`,
        [businessId, row.id, count.itemId, kind, quantity, userId],
      );
    }
    return { ok: true as const, addedBack };
  }, businessId);
}

// ── Sales ──

export type SaleInput = {
  clientRef: string | null;
  payment: Sale["payment"];
  mpesaCode: string | null;
  customer: string | null;
  /** A way it sells (optionId), or a quick sale with no item: its words and the money (name, amountMinor). */
  lines: Array<{ optionId?: string; name?: string; quantity?: number; amountMinor?: number; unitPriceMinor?: number }>;
};

/** A quick sale's line: no item, so no stock; just what was sold, in their words, and the money. */
export const QUICK_KIND = "other";

export async function recordSale(businessId: string, day: string, input: SaleInput, userId: string): Promise<{ ok: true; id: string; totalMinor: number; repeated: boolean } | Problem> {
  return inBusiness(async (_db, client) => {
    if (input.clientRef) {
      const { rows } = await client.query("select id, total_minor from shop_sales where business_id = $1 and client_ref = $2", [businessId, input.clientRef]);
      if (rows[0]) return { ok: true as const, id: rows[0].id, totalMinor: Number(rows[0].total_minor), repeated: true };
    }
    const row = await writableDay(client, businessId, day);
    if ("ok" in row) return row;
    const { rows: found } = await client.query("select id, stock_item_id, name, kind, unit, price_minor, uses, price_open, active from shop_sell_options where business_id = $1 and id = any($2::uuid[])", [businessId, input.lines.flatMap((line) => (line.optionId ? [line.optionId] : []))]);
    const byId = new Map(found.map((option) => [option.id, option]));
    const priced = [];
    for (const line of input.lines) {
      if (!line.optionId) {
        // A quick sale: the money, with the trader's own words for it.
        if (!line.amountMinor || line.amountMinor <= 0) return problem(400, "invalid_amount", "A quick sale needs the amount.");
        const name = (line.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || "Sale";
        priced.push({ option: { id: null, name, kind: QUICK_KIND, unit: "sale", price_minor: line.amountMinor, stock_item_id: null }, quantity: 1, unitPriceMinor: line.amountMinor, totalMinor: line.amountMinor, stockUsed: 0 });
        continue;
      }
      const option = byId.get(line.optionId);
      if (!option || !option.active) return problem(400, "invalid_option", "One of those isn't for sale in this book any more. Refresh and try again.");
      if (line.unitPriceMinor !== undefined && !option.price_open && line.unitPriceMinor !== Number(option.price_minor)) {
        return problem(400, "price_fixed", `${option.name} sells at its set price. A manager can mark it "price agreed at the counter".`);
      }
      const price = priceLine({ priceMinor: Number(option.price_minor), uses: Number(option.uses) }, line);
      if (!price) return problem(400, "invalid_quantity", `Check the quantity or amount for ${option.name}.`);
      priced.push({ option, ...price });
    }
    if (input.mpesaCode) {
      const { rows } = await client.query("select to_char(sold_at at time zone coalesce((select time_zone from businesses where id = $1), 'Africa/Nairobi'), 'DD Mon HH24:MI') as at from shop_sales where business_id = $1 and mpesa_code = $2 and voided_at is null", [businessId, input.mpesaCode]);
      if (rows[0]) return problem(409, "mpesa_code_used", `M-Pesa code ${input.mpesaCode} is already on a sale (${rows[0].at}). One payment pays for one sale.`);
    }
    const totalMinor = priced.reduce((total, line) => total + line.totalMinor, 0);
    const { rows: [sale] } = await client.query(
      "insert into shop_sales (business_id, day_id, sold_by, payment, mpesa_code, customer, total_minor, client_ref) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
      [businessId, row.id, userId, input.payment, input.mpesaCode, input.customer, totalMinor, input.clientRef],
    );
    for (const line of priced) {
      await client.query(
        `insert into shop_sale_lines (business_id, sale_id, sell_option_id, name, kind, unit, quantity, unit_price_minor, list_price_minor, total_minor, stock_item_id, stock_used)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [businessId, sale.id, line.option.id, line.option.name, line.option.kind, line.option.unit, line.quantity, line.unitPriceMinor, Number(line.option.price_minor), line.totalMinor, line.option.stock_item_id, line.stockUsed],
      );
    }
    return { ok: true as const, id: sale.id, totalMinor, repeated: false };
  }, businessId);
}

export async function voidSale(businessId: string, saleId: string, reason: string, userId: string, manager: boolean): Promise<{ ok: true; totalMinor: number; day: string; soldBy: string | null } | Problem> {
  return inBusiness(async (_db, client) => {
    const { rows } = await client.query(
      "select s.id, s.sold_by, s.channel, s.total_minor, s.voided_at, d.closed_at, to_char(d.day, 'YYYY-MM-DD') as day from shop_sales s join shop_days d on d.id = s.day_id where s.business_id = $1 and s.id = $2 for update of s",
      [businessId, saleId],
    );
    const sale = rows[0];
    if (!sale) return problem(404, "not_found", "That sale isn't in this book.");
    if (sale.channel === "online" && !manager) return problem(403, "online_order", "That's an online order: cancel the order itself under Orders, and it leaves the book.");
    if (sale.voided_at) return problem(409, "already_voided", "That sale was already cancelled.");
    if (sale.closed_at) return problem(409, "day_closed", "That day is closed. A manager can reopen it first.");
    if (!manager && sale.sold_by !== userId) return problem(403, "not_yours", "You can cancel only your own sales. Ask a manager.");
    await client.query("update shop_sales set voided_at = now(), voided_by = $3, void_reason = $4 where business_id = $1 and id = $2", [businessId, saleId, userId, reason]);
    return { ok: true as const, totalMinor: Number(sale.total_minor), day: sale.day, soldBy: sale.sold_by };
  }, businessId);
}

// ── Stock in and out, and expenses ──

export type MoveInput = { itemId: string; kind: Move["kind"]; quantity: number; costMinor: number | null; paidFrom: "cash" | "mpesa" | "owner" | "credit" | null; supplier: string | null; note: string | null };

export async function addMove(businessId: string, day: string, input: MoveInput, userId: string): Promise<{ ok: true; id: string } | Problem> {
  return inBusiness(async (_db, client) => {
    const row = await writableDay(client, businessId, day);
    if ("ok" in row) return row;
    const { rows: known } = await client.query("select id from shop_stock_items where business_id = $1 and id = $2", [businessId, input.itemId]);
    if (!known[0]) return problem(400, "invalid_item", "That item isn't in this book.");
    const { rows } = await client.query(
      "insert into shop_moves (business_id, day_id, stock_item_id, kind, quantity, cost_minor, paid_from, supplier, note, recorded_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id",
      [businessId, row.id, input.itemId, input.kind, qty(input.quantity), input.costMinor, input.paidFrom, input.supplier, input.note, userId],
    );
    // The latest price paid becomes the item's cost, so profit keeps up with the market.
    if (input.kind === "received" && input.costMinor) {
      await client.query("update shop_stock_items set cost_minor = $3 where business_id = $1 and id = $2", [businessId, input.itemId, Math.round(input.costMinor / qty(input.quantity))]);
    }
    return { ok: true as const, id: rows[0].id };
  }, businessId);
}

export type ExpenseInput = { category: string; amountMinor: number; paidFrom: Expense["paidFrom"]; note: string | null };

export async function addExpense(businessId: string, day: string, input: ExpenseInput, userId: string): Promise<{ ok: true; id: string } | Problem> {
  return inBusiness(async (_db, client) => {
    const row = await writableDay(client, businessId, day);
    if ("ok" in row) return row;
    const { rows } = await client.query(
      "insert into shop_expenses (business_id, day_id, category, amount_minor, paid_from, note, recorded_by) values ($1, $2, $3, $4, $5, $6, $7) returning id",
      [businessId, row.id, input.category, input.amountMinor, input.paidFrom, input.note, userId],
    );
    return { ok: true as const, id: rows[0].id };
  }, businessId);
}

/** Removes a delivery, waste or expense entry: the person who wrote it, or a manager, while the day is open. */
export async function removeEntry(businessId: string, table: "moves" | "expenses", id: string, userId: string, manager: boolean): Promise<{ ok: true } | Problem> {
  return inBusiness(async (_db, client) => {
    const name = table === "moves" ? "shop_moves" : "shop_expenses";
    const { rows } = await client.query(`select e.recorded_by, d.closed_at from ${name} e join shop_days d on d.id = e.day_id where e.business_id = $1 and e.id = $2`, [businessId, id]);
    if (!rows[0]) return problem(404, "not_found", "That entry isn't in this book.");
    if (rows[0].closed_at) return problem(409, "day_closed", "That day is closed. A manager can reopen it first.");
    if (!manager && rows[0].recorded_by !== userId) return problem(403, "not_yours", "You can remove only your own entries. Ask a manager.");
    await client.query(`delete from ${name} where business_id = $1 and id = $2`, [businessId, id]);
    return { ok: true as const };
  }, businessId);
}

// ── Closing and reopening ──

export type CloseInput = { counts: Array<{ itemId: string; quantity: number }>; cashCountedMinor: number; tillReportedMinor: number | null; note: string | null };

export async function closeDay(businessId: string, day: string, input: CloseInput, userId: string): Promise<{ ok: true; view: DayView } | Problem> {
  return inBusiness(async (_db, client) => {
    const row = await writableDay(client, businessId, day);
    if ("ok" in row) return row;
    const catalog = await catalogIn(client, businessId);
    const known = new Set(catalog.items.map((item) => item.id));
    if (input.counts.some((count) => !known.has(count.itemId))) return problem(400, "invalid_item", "One of those items isn't in this book.");
    for (const count of input.counts) {
      await client.query(
        `insert into shop_counts (business_id, day_id, stock_item_id, kind, quantity, counted_by) values ($1, $2, $3, 'closing', $4, $5)
         on conflict (day_id, stock_item_id, kind) do update set quantity = excluded.quantity, counted_by = excluded.counted_by, counted_at = now()`,
        [businessId, row.id, count.itemId, qty(count.quantity), userId],
      );
    }
    const { rows: counted } = await client.query("select stock_item_id from shop_counts where business_id = $1 and day_id = $2 and kind = 'closing'", [businessId, row.id]);
    const have = new Set(counted.map((count) => count.stock_item_id));
    const missing = catalog.items.filter((item) => item.active && !have.has(item.id)).map((item) => item.name);
    if (missing.length) return problem(400, "counts_missing", `Count what's left of ${missing.join(", ")} before closing.`);
    await client.query(
      "update shop_days set closed_at = now(), closed_by = $3, cash_counted_minor = $4, till_reported_minor = $5, note = $6 where business_id = $1 and id = $2",
      [businessId, row.id, userId, input.cashCountedMinor, input.tillReportedMinor, input.note],
    );
    const people = await peopleIn(client, businessId);
    const view = (await dayRecords(client, businessId, (await findDay(client, businessId, day))!, catalog, day, people)).view;
    return { ok: true as const, view };
  }, businessId);
}

export async function reopenDay(businessId: string, day: string): Promise<{ ok: true } | Problem> {
  return inBusiness(async (_db, client) => {
    const { rowCount } = await client.query("update shop_days set closed_at = null, closed_by = null where business_id = $1 and day = $2 and closed_at is not null", [businessId, day]);
    return rowCount ? { ok: true as const } : problem(409, "not_closed", "That day isn't closed.");
  }, businessId);
}

// ── Over a period ──

export type PeriodView = ReturnType<typeof profitOf> & {
  from: string;
  to: string;
  daily: Array<{ day: string; closed: boolean; salesMinor: number; onlineMinor: number; cashMinor: number; mpesaMinor: number; creditMinor: number; expensesMinor: number; unrecordedMinor: number; overnightMinor: number; cashDifferenceMinor: number | null; mpesaDifferenceMinor: number | null; closedByName: string | null }>;
  byPerson: Record<string, { name: string; count: number; totalMinor: number; shortMinor: number }>;
};

export async function getPeriod(businessId: string, from: string, to: string): Promise<PeriodView> {
  return inBusiness(async (_db, client) => {
    const [catalog, people] = await Promise.all([catalogIn(client, businessId), peopleIn(client, businessId)]);
    const { rows } = await client.query(`select ${DAY_COLUMNS} from shop_days where business_id = $1 and day between $2 and $3 order by day`, [businessId, from, to]);
    const days = [];
    // Each day's "last night" is the day before it in the book: the first one's is looked up.
    const first = rows[0] ? await dayBefore(client, businessId, toDay(rows[0]).day) : null;
    let night = first ? nightOf((await dayRecords(client, businessId, first, catalog, first.day, people)).view) : null;
    for (const raw of rows) {
      const row = toDay(raw);
      const { input, view } = await dayRecords(client, businessId, row, catalog, row.day, people, night);
      days.push({ ...input, reckoning: view.reckoning, view, row });
      night = nightOf(view);
    }
    const profit = profitOf(catalog.items, days);
    const byPerson: PeriodView["byPerson"] = {};
    for (const day of days) {
      for (const [id, sold] of Object.entries(day.reckoning.sales.byPerson)) {
        byPerson[id] ??= { name: id === "online" ? "Online orders" : people[id] ?? "Someone who left", count: 0, totalMinor: 0, shortMinor: 0 };
        byPerson[id].count += sold.count;
        byPerson[id].totalMinor += sold.totalMinor;
      }
      // A day's shortage is put to the person who closed it: they counted the cash.
      const short = Math.max(0, -(day.reckoning.cash.differenceMinor ?? 0));
      if (short && day.row.closedBy) {
        byPerson[day.row.closedBy] ??= { name: people[day.row.closedBy] ?? "Someone who left", count: 0, totalMinor: 0, shortMinor: 0 };
        byPerson[day.row.closedBy].shortMinor += short;
      }
    }
    return {
      ...profit, from, to, byPerson,
      daily: days.map((day) => ({
        day: day.row.day, closed: day.closed,
        salesMinor: day.reckoning.sales.totalMinor, onlineMinor: day.reckoning.sales.byChannel.online.totalMinor,
        cashMinor: day.reckoning.sales.byPayment.cash, mpesaMinor: day.reckoning.sales.byPayment.mpesa, creditMinor: day.reckoning.sales.byPayment.credit,
        expensesMinor: day.expenses.reduce((total, expense) => total + expense.amountMinor, 0),
        unrecordedMinor: day.reckoning.unrecordedMinor, overnightMinor: day.reckoning.overnightMinor,
        cashDifferenceMinor: day.reckoning.cash.differenceMinor, mpesaDifferenceMinor: day.reckoning.mpesa.differenceMinor,
        closedByName: day.view.closedByName,
      })),
    };
  }, businessId);
}

// ── Orders paid on delivery ──

/** An online order paid on delivery, once the money is in: cash in the drawer or M-Pesa to the till. */
export async function settleOnline(businessId: string, saleId: string, payment: "cash" | "mpesa"): Promise<{ ok: true; reference: string | null; totalMinor: number } | Problem> {
  return inBusiness(async (_db, client) => {
    const { rows: [sale] } = await client.query(
      `select s.id, s.payment, s.order_reference, s.total_minor, s.voided_at, d.closed_at from shop_sales s join shop_days d on d.id = s.day_id
       where s.business_id = $1 and s.id = $2 and s.channel = 'online' for update of s`,
      [businessId, saleId],
    );
    if (!sale) return problem(404, "not_found", "That online order isn't in this book.");
    if (sale.voided_at) return problem(409, "already_voided", "That order's sale was cancelled.");
    if (sale.closed_at) return problem(409, "day_closed", "That day is closed. A manager can reopen it first.");
    if (sale.payment !== "on_delivery" && sale.payment !== "cash" && sale.payment !== "mpesa") return problem(409, "paid_online", "That order was paid online, so it's in neither the drawer nor the till.");
    await client.query("update shop_sales set payment = $3 where business_id = $1 and id = $2", [businessId, saleId, payment]);
    return { ok: true as const, reference: sale.order_reference, totalMinor: Number(sale.total_minor) };
  }, businessId);
}

/** The online menu's items whose stock follows the shop book (stock.ts): linked, with the book on. */
export async function stockFromBook(businessId: string): Promise<string[]> {
  return inBusiness(async (_db, client) => (await client.query(
    `select o.price_item_id from shop_sell_options o join shop_books b on b.business_id = o.business_id
     where o.business_id = $1 and b.enabled and o.price_item_id is not null and o.stock_item_id is not null and o.uses > 0`,
    [businessId],
  )).rows.map((row) => row.price_item_id as string), businessId);
}
