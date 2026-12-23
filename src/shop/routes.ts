// src/shop/routes.ts
//
// The shop book's API, for the dashboard's Shop book page (web/console/pages/shop.tsx).
// Off for a business until a Bila Matata admin turns it on; then:
//
//   GET    …/shop                          agent    the book, what it sells, and today
//   PATCH  …/shop                          manager  the cash float left each morning
//   POST   …/shop/items, PATCH …/items/:id manager  what it holds and counts
//   POST   …/shop/options, PATCH …/options/:id      manager  the ways it sells each
//   GET    …/shop/days/:day                agent    a day (attendants: their own sales, no expected figures)
//   PUT    …/shop/days/:day/counts         agent    the morning (or evening) count
//   POST   …/shop/days/:day/sales          agent    a sale
//   POST   …/shop/sales/:id/void           agent    cancel a sale, with a reason (their own; a manager any)
//   POST   …/shop/days/:day/moves          agent    stock in (a delivery), waste, own use
//   POST   …/shop/days/:day/expenses       agent    money paid out
//   DELETE …/shop/moves/:id, …/expenses/:id agent   remove an entry (their own; a manager any)
//   POST   …/shop/days/:day/close          agent    the evening count and the cash counted
//   POST   …/shop/days/:day/reopen         manager
//   GET    …/shop/period?from&to           manager  profit, shortages and sales over days
//   PATCH  /v1/platform/businesses/:id/shop-book  platform admin  turn it on or off
//
// Attendants count blind: they never see the cash or stock the book expects,
// so what they count is what's there. Managers and owners see the reckoning.

import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { requireBusinessRole, requirePlatformAdmin, requireStaff, ROLE_RANK, staffOf } from "../staff/auth.ts";
import { anyBusinessById } from "../businesses/registry.ts";
import { alertTeam } from "../conversations/team-alerts.ts";
import type { Business } from "../db/schema.ts";
import {
  addDays, addExpense, addMove, closeDay, getBook, getCatalog, getDay, getPeriod, isDay, isId, localDay, recordSale, removeEntry, reopenDay, saveCounts, saveItem, saveOption, setBook, voidSale,
  type DayView, type ItemInput, type OptionInput, type Problem,
} from "./store.ts";

const MAX_DAYS_BACK = 92;
const MAX_LINES = 30;
const MAX_COUNTS = 200;

// ── Reading what the screen sent ──

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
};
const optionalText = (value: unknown, max: number): string | null | false => (value === undefined || value === null || value === "" ? null : text(value, max) ?? false);
/** Shillings (with cents) to minor units; null when missing, NaN when wrong. */
const shillings = (value: unknown): number | null => {
  if (value === undefined || value === null || value === "") return null;
  const amount = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/[,\s]/g, "")) : NaN;
  return Number.isFinite(amount) && amount >= 0 && amount <= 100_000_000 ? Math.round(amount * 100) : NaN;
};
const quantity = (value: unknown): number => {
  const amount = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/,/g, "")) : NaN;
  return Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000 ? amount : NaN;
};

function readItem(body: any, current?: ItemInput): ItemInput | string {
  const name = body.name === undefined && current ? current.name : text(body.name, 80);
  if (!name) return "name is 1 to 80 characters (Beef, Goat, 4mm clear glass).";
  const unit = body.unit === undefined && current ? current.unit : text(body.unit, 16);
  if (!unit) return "unit is how you count it (kg, piece, sq ft), up to 16 characters.";
  const cost = body.cost === undefined ? current?.costMinor ?? null : shillings(body.cost);
  if (cost !== null && Number.isNaN(cost)) return "cost is what one unit costs you, in shillings.";
  const low = body.low_level === undefined ? current?.lowLevel ?? null : body.low_level === null || body.low_level === "" ? null : quantity(body.low_level);
  if (low !== null && Number.isNaN(low)) return "low_level is a quantity.";
  return { name, unit, costMinor: cost, lowLevel: low, active: typeof body.active === "boolean" ? body.active : current?.active ?? true, position: Number.isInteger(body.position) ? body.position : current?.position ?? 0 };
}

function readOption(body: any, current?: OptionInput): OptionInput | string {
  const name = body.name === undefined && current ? current.name : text(body.name, 80);
  if (!name) return "name is 1 to 80 characters (Beef retail, Beef wholesale, Beef fry plate).";
  const kind = body.kind === undefined ? current?.kind ?? "retail" : text(body.kind, 24)?.toLowerCase();
  if (!kind) return "kind is retail, wholesale, cooked, service, or your own word (up to 24 characters).";
  const unit = body.unit === undefined && current ? current.unit : text(body.unit, 16);
  if (!unit) return "unit is how it's sold (kg, plate, piece, sq ft).";
  const price = body.price === undefined && current ? current.priceMinor : shillings(body.price);
  if (price === null || Number.isNaN(price)) return "price is in shillings, per unit sold.";
  const stockItemId = body.stock_item_id === undefined ? current?.stockItemId ?? null : body.stock_item_id === null ? null : isId(body.stock_item_id) ? body.stock_item_id : undefined;
  if (stockItemId === undefined) return "stock_item_id is the item it draws from, or null for a service.";
  const uses = body.uses === undefined ? current?.uses ?? 1 : quantity(body.uses);
  if (Number.isNaN(uses) || uses > 10_000) return "uses is how much stock one unit sold takes (1 for a kilo sold by the kilo, 0.25 for a quarter-kilo plate).";
  return { stockItemId, name, kind, unit, priceMinor: price, uses: stockItemId ? uses : 0, priceOpen: typeof body.price_open === "boolean" ? body.price_open : current?.priceOpen ?? false, active: typeof body.active === "boolean" ? body.active : current?.active ?? true, position: Number.isInteger(body.position) ? body.position : current?.position ?? 0 };
}

function readCounts(value: unknown): Array<{ itemId: string; quantity: number }> | string {
  if (!Array.isArray(value) || value.length > MAX_COUNTS) return "counts is a list of { item_id, quantity }.";
  const counts = [];
  for (const entry of value) {
    const count = quantity(entry?.quantity);
    if (!isId(entry?.item_id) || Number.isNaN(count)) return "Each count needs an item_id and a quantity of 0 or more.";
    counts.push({ itemId: entry.item_id, quantity: count });
  }
  return counts;
}

// ── Who may write which day ──

type Access = { manager: boolean; userId: string; business: Business };
const access = (req: Request): Access => {
  const context = staffOf(req);
  return { manager: ROLE_RANK[context.role!] >= ROLE_RANK.manager, userId: context.user.id, business: context.business! };
};

/** Attendants: today, and yesterday until it's closed (a close after midnight). Managers: the last 92 days. */
function dayAllowed(day: string, who: Access): string | null {
  if (!isDay(day)) return "That isn't a date (YYYY-MM-DD).";
  const today = localDay(who.business.timeZone);
  if (day > today) return "That day hasn't come yet.";
  const oldest = addDays(today, who.manager ? -MAX_DAYS_BACK : -1);
  if (day < oldest) return who.manager ? `Days older than ${MAX_DAYS_BACK} days can't be changed.` : "You can write today's book (and yesterday's, until it's closed). Ask a manager to correct an older day.";
  return null;
}

/** What an attendant sees of a day: their own sales and what's been counted, never what the book expects. */
function forAttendant(view: DayView, userId: string) {
  const mine = view.sales.filter((sale) => sale.soldBy === userId);
  const live = mine.filter((sale) => !sale.voided);
  return {
    day: view.day, closed: view.closed, closedAt: view.closedAt, closedByName: view.closedByName,
    counts: view.counts,
    sales: mine,
    mine: { count: live.length, totalMinor: live.reduce((total, sale) => total + sale.totalMinor, 0), cashMinor: live.filter((sale) => sale.payment === "cash").reduce((total, sale) => total + sale.totalMinor, 0), mpesaMinor: live.filter((sale) => sale.payment === "mpesa").reduce((total, sale) => total + sale.totalMinor, 0), creditMinor: live.filter((sale) => sale.payment === "credit").reduce((total, sale) => total + sale.totalMinor, 0) },
    moves: view.moves,
    expenses: view.expenses,
    full: false as const,
  };
}

const forManager = (view: DayView) => ({ ...view, full: true as const });

// ── Telling the owner ──

const ksh = (minor: number) => `KSh ${Math.round(minor / 100).toLocaleString("en-US")}`;
const amount = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 3 });

export function closingSummary(view: DayView): { summary: string; anything: boolean } {
  const r = view.reckoning;
  const parts = [`Sales ${ksh(r.sales.totalMinor)} (cash ${ksh(r.sales.byPayment.cash)}, M-Pesa ${ksh(r.sales.byPayment.mpesa)}${r.sales.byPayment.credit ? `, credit ${ksh(r.sales.byPayment.credit)}` : ""}).`];
  const cash = r.cash.differenceMinor;
  if (cash !== null) parts.push(cash === 0 ? "Cash matches." : cash < 0 ? `Cash short ${ksh(-cash)}.` : `Cash over ${ksh(cash)}.`);
  const mpesa = r.mpesa.differenceMinor;
  if (mpesa !== null && mpesa !== 0) parts.push(mpesa < 0 ? `M-Pesa short ${ksh(-mpesa)}.` : `M-Pesa over ${ksh(mpesa)}.`);
  const missing = r.items.filter((item) => (item.unrecorded ?? 0) > 0);
  if (missing.length) parts.push(`Stock gone without a sale: ${missing.map((item) => `${item.name} ${amount(item.unrecorded!)} ${item.unit}${item.unrecordedMinor ? ` (${ksh(item.unrecordedMinor)})` : ""}`).join(", ")}.`);
  const noMorning = r.items.filter((item) => item.opening === null).map((item) => item.name);
  if (noMorning.length) parts.push(`No morning count for ${noMorning.join(", ")}.`);
  const low = r.items.filter((item) => item.low).map((item) => item.name);
  if (low.length) parts.push(`Running low: ${low.join(", ")}.`);
  if (r.sales.voided.count) parts.push(`${r.sales.voided.count} sale${r.sales.voided.count === 1 ? "" : "s"} cancelled (${ksh(r.sales.voided.totalMinor)}).`);
  if (view.closedByName) parts.push(`Closed by ${view.closedByName}.`);
  return { summary: parts.join(" "), anything: r.toExplainMinor > 0 };
}

function tell(business: Business, event: { what: "closed" | "voided"; day: string; summary: string; urgent: boolean }) {
  void alertTeam(business, { kind: "shop", ...event }).catch((error) => console.error(`[shop] ${business.id} alert failed:`, error));
}

// ── Routes ──

export function registerShopRoutes(app: Express, secret: string): void {
  const staff = requireStaff(secret);
  const base = "/v1/staff/businesses/:businessId/shop";
  const json = express.json({ limit: "64kb" });
  const send = (res: Response, result: Problem) => res.status(result.status).json({ error: result.error, message: result.message });
  const handle = (fn: (req: Request, res: Response, who: Access) => Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const who = access(req);
        const book = await getBook(who.business.id);
        if (!book.enabled) return res.status(404).json({ error: "not_on", message: "The shop book isn't on for this business. Ask the Bila Matata team." });
        await fn(req, res, who);
      } catch (error) {
        next(error);
      }
    };
  const onDay = (fn: (req: Request, res: Response, who: Access, day: string) => Promise<unknown>) =>
    handle(async (req, res, who) => {
      const day = String(req.params.day);
      const refused = dayAllowed(day, who);
      if (refused) return res.status(400).json({ error: "invalid_day", message: refused });
      await fn(req, res, who, day);
    });
  const dayFor = async (who: Access, day: string) => {
    const view = await getDay(who.business.id, day);
    return who.manager ? forManager(view) : forAttendant(view, who.userId);
  };

  // Whether it's on: the dashboard shows its page only then.
  app.get(`${base}/status`, staff, requireBusinessRole("viewer"), async (req, res, next) => {
    try {
      res.json({ enabled: (await getBook(access(req).business.id)).enabled });
    } catch (error) {
      next(error);
    }
  });

  // The book, what it sells, and today: the whole screen in one call.
  app.get(base, staff, requireBusinessRole("agent"), async (req, res, next) => {
    try {
      const who = access(req);
      const book = await getBook(who.business.id);
      if (!book.enabled) return res.json({ enabled: false });
      const today = localDay(who.business.timeZone);
      const [catalog, day, yesterday] = await Promise.all([getCatalog(who.business.id), dayFor(who, today), getDay(who.business.id, addDays(today, -1))]);
      res.json({
        enabled: true, manager: who.manager, today, time_zone: who.business.timeZone,
        opening_float_minor: book.openingFloatMinor,
        items: catalog.items, options: catalog.options, day,
        // Yesterday's book left open: the attendant closes it before starting today.
        yesterday_open: yesterday.exists && !yesterday.closed ? yesterday.day : null,
      });
    } catch (error) {
      next(error);
    }
  });

  app.patch(base, staff, requireBusinessRole("manager"), json, handle(async (req, res, who) => {
    const float = shillings(req.body?.opening_float);
    if (float === null || Number.isNaN(float)) return res.status(400).json({ error: "invalid_float", message: "opening_float is the cash left in the drawer each morning, in shillings." });
    res.json(await setBook(who.business.id, { openingFloatMinor: float }));
  }));

  app.post(`${base}/items`, staff, requireBusinessRole("manager"), json, handle(async (req, res, who) => {
    const input = readItem(req.body ?? {});
    if (typeof input === "string") return res.status(400).json({ error: "invalid_item", message: input });
    res.status(201).json(await saveItem(who.business.id, input));
  }));

  app.patch(`${base}/items/:id`, staff, requireBusinessRole("manager"), json, handle(async (req, res, who) => {
    const id = String(req.params.id);
    const current = isId(id) ? (await getCatalog(who.business.id)).items.find((item) => item.id === id) : undefined;
    if (!current) return res.status(404).json({ error: "not_found" });
    const input = readItem(req.body ?? {}, current);
    if (typeof input === "string") return res.status(400).json({ error: "invalid_item", message: input });
    res.json(await saveItem(who.business.id, input, id));
  }));

  app.post(`${base}/options`, staff, requireBusinessRole("manager"), json, handle(async (req, res, who) => {
    const input = readOption(req.body ?? {});
    if (typeof input === "string") return res.status(400).json({ error: "invalid_option", message: input });
    const saved = await saveOption(who.business.id, input);
    if (saved && "ok" in saved) return send(res, saved);
    res.status(201).json(saved);
  }));

  app.patch(`${base}/options/:id`, staff, requireBusinessRole("manager"), json, handle(async (req, res, who) => {
    const id = String(req.params.id);
    const current = isId(id) ? (await getCatalog(who.business.id)).options.find((option) => option.id === id) : undefined;
    if (!current) return res.status(404).json({ error: "not_found" });
    const input = readOption(req.body ?? {}, current);
    if (typeof input === "string") return res.status(400).json({ error: "invalid_option", message: input });
    const saved = await saveOption(who.business.id, input, id);
    if (saved && "ok" in saved) return send(res, saved);
    res.json(saved);
  }));

  app.get(`${base}/days/:day`, staff, requireBusinessRole("agent"), onDay(async (_req, res, who, day) => {
    res.json(await dayFor(who, day));
  }));

  app.put(`${base}/days/:day/counts`, staff, requireBusinessRole("agent"), json, onDay(async (req, res, who, day) => {
    const kind = req.body?.kind;
    if (kind !== "opening" && kind !== "closing") return res.status(400).json({ error: "invalid_kind", message: "kind is opening or closing." });
    const counts = readCounts(req.body?.counts);
    if (typeof counts === "string") return res.status(400).json({ error: "invalid_counts", message: counts });
    const saved = await saveCounts(who.business.id, day, kind, counts, who.userId, who.manager);
    if (!saved.ok) return send(res, saved);
    res.json(await dayFor(who, day));
  }));

  app.post(`${base}/days/:day/sales`, staff, requireBusinessRole("agent"), json, onDay(async (req, res, who, day) => {
    const body = req.body ?? {};
    const payment = body.payment;
    if (payment !== "cash" && payment !== "mpesa" && payment !== "credit") return res.status(400).json({ error: "invalid_payment", message: "payment is cash, mpesa or credit." });
    const code = body.mpesa_code ? String(body.mpesa_code).toUpperCase().replace(/\s/g, "") : null;
    if (code !== null && !/^[A-Z0-9]{8,12}$/.test(code)) return res.status(400).json({ error: "invalid_mpesa_code", message: "An M-Pesa code is 10 letters and numbers, like SLK4H7XQ2P." });
    if (code && payment !== "mpesa") return res.status(400).json({ error: "invalid_mpesa_code", message: "An M-Pesa code goes with an M-Pesa payment." });
    const customer = optionalText(body.customer, 80);
    if (customer === false) return res.status(400).json({ error: "invalid_customer", message: "customer is up to 80 characters." });
    if (payment === "credit" && !customer) return res.status(400).json({ error: "customer_required", message: "A sale on credit needs the customer's name, so it can be collected." });
    const clientRef = body.client_ref === undefined || body.client_ref === null ? null : typeof body.client_ref === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.client_ref) ? body.client_ref : undefined;
    if (clientRef === undefined) return res.status(400).json({ error: "invalid_client_ref" });
    if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > MAX_LINES) return res.status(400).json({ error: "invalid_lines", message: `A sale has 1 to ${MAX_LINES} lines.` });
    const lines = [];
    for (const line of body.lines) {
      if (!isId(line?.option_id)) return res.status(400).json({ error: "invalid_lines", message: "Each line needs an option_id." });
      const byAmount = line.amount !== undefined && line.amount !== null && line.amount !== "";
      const entry: { optionId: string; quantity?: number; amountMinor?: number; unitPriceMinor?: number } = { optionId: line.option_id };
      if (byAmount) {
        const minor = shillings(line.amount);
        if (!minor || Number.isNaN(minor)) return res.status(400).json({ error: "invalid_lines", message: "amount is the money the customer asked for, in shillings." });
        entry.amountMinor = minor;
      } else {
        entry.quantity = quantity(line.quantity);
      }
      if (line.unit_price !== undefined && line.unit_price !== null && line.unit_price !== "") {
        const unitPrice = shillings(line.unit_price);
        if (unitPrice === null || Number.isNaN(unitPrice)) return res.status(400).json({ error: "invalid_lines", message: "unit_price is in shillings." });
        entry.unitPriceMinor = unitPrice;
      }
      lines.push(entry);
    }
    const sold = await recordSale(who.business.id, day, { clientRef, payment, mpesaCode: code, customer: customer || null, lines }, who.userId);
    if (!sold.ok) return send(res, sold);
    res.status(sold.repeated ? 200 : 201).json({ id: sold.id, total_minor: sold.totalMinor, repeated: sold.repeated });
  }));

  app.post(`${base}/sales/:id/void`, staff, requireBusinessRole("agent"), json, handle(async (req, res, who) => {
    const reason = text(req.body?.reason, 200);
    if (!reason || reason.length < 3) return res.status(400).json({ error: "reason_required", message: "Say why it's cancelled (wrong item, customer changed their mind)." });
    const id = String(req.params.id);
    if (!isId(id)) return res.status(404).json({ error: "not_found" });
    const voided = await voidSale(who.business.id, id, reason, who.userId, who.manager);
    if (!voided.ok) return send(res, voided);
    const name = staffOf(req).user.name;
    tell(who.business, { what: "voided", day: voided.day, summary: `${name} cancelled a sale of ${ksh(voided.totalMinor)}: "${reason}".`, urgent: false });
    res.json({ ok: true });
  }));

  app.post(`${base}/days/:day/moves`, staff, requireBusinessRole("agent"), json, onDay(async (req, res, who, day) => {
    const body = req.body ?? {};
    if (!["received", "waste", "own_use"].includes(body.kind)) return res.status(400).json({ error: "invalid_kind", message: "kind is received, waste or own_use." });
    const amountIn = quantity(body.quantity);
    if (!isId(body.item_id) || Number.isNaN(amountIn) || amountIn <= 0) return res.status(400).json({ error: "invalid_move", message: "Each entry needs an item_id and a quantity above 0." });
    const cost = body.kind === "received" ? shillings(body.cost) : null;
    if (cost !== null && Number.isNaN(cost)) return res.status(400).json({ error: "invalid_cost", message: "cost is what the whole delivery cost, in shillings." });
    const paidFrom = body.kind === "received" && cost ? body.paid_from ?? "owner" : null;
    if (paidFrom !== null && !["cash", "mpesa", "owner", "credit"].includes(paidFrom)) return res.status(400).json({ error: "invalid_paid_from", message: "paid_from is cash (from the drawer), mpesa, owner or credit." });
    const supplier = optionalText(body.supplier, 80);
    const note = optionalText(body.note, 200);
    if (supplier === false || note === false) return res.status(400).json({ error: "invalid_text" });
    const added = await addMove(who.business.id, day, { itemId: body.item_id, kind: body.kind, quantity: amountIn, costMinor: cost, paidFrom, supplier, note }, who.userId);
    if (!added.ok) return send(res, added);
    res.status(201).json(await dayFor(who, day));
  }));

  app.post(`${base}/days/:day/expenses`, staff, requireBusinessRole("agent"), json, onDay(async (req, res, who, day) => {
    const body = req.body ?? {};
    const category = text(body.category, 40);
    const amountOut = shillings(body.amount);
    if (!category) return res.status(400).json({ error: "invalid_category", message: "category is what it was for (Transport, Charcoal, Wages)." });
    if (!amountOut || Number.isNaN(amountOut)) return res.status(400).json({ error: "invalid_amount", message: "amount is in shillings, above 0." });
    const paidFrom = body.paid_from ?? "cash";
    if (!["cash", "mpesa", "owner"].includes(paidFrom)) return res.status(400).json({ error: "invalid_paid_from", message: "paid_from is cash (from the drawer), mpesa or owner." });
    const note = optionalText(body.note, 200);
    if (note === false) return res.status(400).json({ error: "invalid_text" });
    const added = await addExpense(who.business.id, day, { category, amountMinor: amountOut, paidFrom, note }, who.userId);
    if (!added.ok) return send(res, added);
    res.status(201).json(await dayFor(who, day));
  }));

  for (const table of ["moves", "expenses"] as const) {
    app.delete(`${base}/${table}/:id`, staff, requireBusinessRole("agent"), handle(async (req, res, who) => {
      const id = String(req.params.id);
      if (!isId(id)) return res.status(404).json({ error: "not_found" });
      const removed = await removeEntry(who.business.id, table, id, who.userId, who.manager);
      if (!removed.ok) return send(res, removed);
      res.json({ ok: true });
    }));
  }

  app.post(`${base}/days/:day/close`, staff, requireBusinessRole("agent"), json, onDay(async (req, res, who, day) => {
    const body = req.body ?? {};
    const counts = readCounts(body.counts ?? []);
    if (typeof counts === "string") return res.status(400).json({ error: "invalid_counts", message: counts });
    const cash = shillings(body.cash_counted);
    if (cash === null || Number.isNaN(cash)) return res.status(400).json({ error: "cash_required", message: "Count the cash in the drawer (with the float) and enter it." });
    const till = shillings(body.till_reported);
    if (till !== null && Number.isNaN(till)) return res.status(400).json({ error: "invalid_till", message: "till_reported is what the M-Pesa statement shows for today, in shillings." });
    const note = optionalText(body.note, 500);
    if (note === false) return res.status(400).json({ error: "invalid_text" });
    const closed = await closeDay(who.business.id, day, { counts, cashCountedMinor: cash, tillReportedMinor: till, note }, who.userId);
    if (!closed.ok) return send(res, closed);
    const { summary, anything } = closingSummary(closed.view);
    tell(who.business, { what: "closed", day, summary, urgent: true });
    res.json({ ...(who.manager ? forManager(closed.view) : forAttendant(closed.view, who.userId)), to_explain: anything });
  }));

  app.post(`${base}/days/:day/reopen`, staff, requireBusinessRole("manager"), onDay(async (_req, res, who, day) => {
    const reopened = await reopenDay(who.business.id, day);
    if (!reopened.ok) return send(res, reopened);
    res.json(await dayFor(who, day));
  }));

  app.get(`${base}/period`, staff, requireBusinessRole("manager"), handle(async (req, res, who) => {
    const today = localDay(who.business.timeZone);
    const to = typeof req.query.to === "string" && isDay(req.query.to) ? req.query.to : today;
    const from = typeof req.query.from === "string" && isDay(req.query.from) ? req.query.from : addDays(to, -6);
    if (from > to || from < addDays(to, -MAX_DAYS_BACK)) return res.status(400).json({ error: "invalid_period", message: `Choose up to ${MAX_DAYS_BACK} days.` });
    res.json(await getPeriod(who.business.id, from, to));
  }));

  // Bila Matata turns it on for a business (and off: its records stay, hidden).
  app.patch("/v1/platform/businesses/:id/shop-book", staff, requirePlatformAdmin, json, async (req, res, next) => {
    try {
      if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "invalid_enabled", message: "enabled is true or false." });
      const business = await anyBusinessById(String(req.params.id));
      if (!business) return res.status(404).json({ error: "not_found" });
      res.json(await setBook(business.id, { enabled: req.body.enabled }));
    } catch (error) {
      next(error);
    }
  });
}
