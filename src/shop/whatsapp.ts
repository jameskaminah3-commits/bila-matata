// src/shop/whatsapp.ts
//
// The shop book from WhatsApp, for the team members whose numbers are linked
// (src/owner/assistant.ts): the owner and the attendants write to the
// business's own WhatsApp number, as they already do to change a price.
//
//   MENU                 WhatsApp's own list: today's sales, how to send a sale,
//                        the morning count, the close, the week (managers)…
//   beef 2 cash, …       the counter's short messages, read without the model
//                        (words.ts); anything else, Zaina reads (the shop tools here)
//   YES / NO             a tap on WhatsApp's own buttons: the entry is saved only then,
//                        by the server, with the same rules as the dashboard
//
// Attendants count blind here too: their own sales, never the cash or stock
// the book expects. The day's close reaches the owner as an alert (notify.ts).

import { Type, type FunctionDeclaration } from "@google/genai";
import type { Business } from "../db/schema.ts";
import type { Prepared } from "../owner/changes.ts";
import { ROLE_RANK } from "../staff/auth.ts";
import { amount, closingSummary, ksh, tell } from "./notify.ts";
import { priceLine } from "./reckon.ts";
import {
  addDays, addExpense, addMove, closeDay, dayRefusal, getBook, getCatalog, getDay, getPeriod, localDay, onlineOrders, recordSale, saveCounts, saveItem, saveOption, voidSale,
  type Catalog, type DayView,
} from "./store.ts";
import { findItem, findOption, readShopMessage, type Parsed, type ParsedLine } from "./words.ts";

export type ShopStaff = { userId: string; name: string; role: string };
const rank = (staff: ShopStaff) => ROLE_RANK[staff.role as keyof typeof ROLE_RANK] ?? 0;
const isManager = (staff: ShopStaff) => rank(staff) >= ROLE_RANK.manager;
const label = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const refuse = (error: string, message: string): Prepared => ({ ok: false, error, message });
const paidLabel = (payment: string, code: string | null, customer: string | null) => (payment === "mpesa" ? `M-Pesa${code ? ` ${code}` : ""}` : payment === "credit" ? `on credit to ${customer}` : "cash");

/** The shop book, for this person on WhatsApp: on, and they're an attendant or above. */
export async function shopFor(business: Business, staff: ShopStaff): Promise<Catalog | null> {
  if (rank(staff) < ROLE_RANK.agent) return null;
  if (!(await getBook(business.id)).enabled) return null;
  return getCatalog(business.id);
}

// ── Preparing an entry (saved on YES) ─────────────────────────────────

/** The day an entry goes to: today; the close goes to yesterday first if it was left open. */
async function dayFor(business: Business, closing: boolean): Promise<string> {
  const today = localDay(business.timeZone);
  if (closing) {
    const yesterday = await getDay(business.id, addDays(today, -1));
    if (yesterday.exists && !yesterday.closed) return yesterday.day;
  }
  return today;
}

const itemName = (catalog: Catalog, id: string) => catalog.items.find((item) => item.id === id);

export async function prepareShop(business: Business, staff: ShopStaff, parsed: Parsed, catalog: Catalog): Promise<Prepared> {
  const day = await dayFor(business, parsed.kind === "close");
  const kind = "shop" as const;
  switch (parsed.kind) {
    case "sale": {
      const parts: string[] = [];
      let total = 0;
      for (const line of parsed.lines) {
        if (!line.optionId) {
          parts.push(`${line.name ?? "Sale"}: ${ksh(line.amountMinor ?? 0)}`);
          total += line.amountMinor ?? 0;
          continue;
        }
        const option = catalog.options.find((entry) => entry.id === line.optionId && entry.active);
        if (!option) return refuse("not_in_book", "That isn't for sale in the shop book.");
        if (line.unitPriceMinor !== undefined && !option.priceOpen) return refuse("price_fixed", `${option.name} sells at its set price, ${ksh(option.priceMinor)} per ${option.unit}.`);
        const price = priceLine(option, line);
        if (!price) return refuse("invalid_quantity", `How much ${option.name}?`);
        total += price.totalMinor;
        parts.push(`${option.name} ${amount(price.quantity)} ${option.unit} × ${ksh(price.unitPriceMinor)} = ${ksh(price.totalMinor)}`);
      }
      if (parsed.payment === "credit" && !parsed.customer) return refuse("customer_required", "Who owes it? A sale on credit needs their name.");
      return {
        ok: true, kind,
        payload: { action: "sale", day, lines: parsed.lines, payment: parsed.payment, mpesaCode: parsed.mpesaCode, customer: parsed.customer },
        summary: `Sale: ${parts.join("; ")}.\nTotal ${ksh(total)}, ${paidLabel(parsed.payment, parsed.mpesaCode, parsed.customer)}.`,
      };
    }
    case "counts": {
      const missing = catalog.items.filter((item) => item.active && !parsed.counts.some((count) => count.itemId === item.id)).map((item) => item.name);
      return {
        ok: true, kind,
        payload: { action: "counts", day, which: "opening", counts: parsed.counts },
        summary: `Morning count, ${label(day)}: ${parsed.counts.map((count) => `${itemName(catalog, count.itemId)?.name} ${amount(count.quantity)} ${itemName(catalog, count.itemId)?.unit}`).join(", ")}.${missing.length ? `\nNot counted yet: ${missing.join(", ")}.` : ""}`,
      };
    }
    case "close": {
      if (parsed.cashMinor === null) return refuse("cash_required", "Count the cash in the drawer, the float too, and send it with the close: \"close beef 12 goat 6 cash 17700\".");
      const view = await getDay(business.id, day);
      const missing = catalog.items.filter((item) => item.active && !parsed.counts.some((count) => count.itemId === item.id) && view.counts.closing[item.id] === undefined).map((item) => item.name);
      if (missing.length) return refuse("counts_missing", `Count what's left of ${missing.join(", ")} too, then send the close again.`);
      return {
        ok: true, kind,
        payload: { action: "close", day, counts: parsed.counts, cashMinor: parsed.cashMinor, tillMinor: parsed.tillMinor },
        summary: `Close ${label(day)}:\n${parsed.counts.length ? `Left: ${parsed.counts.map((count) => `${itemName(catalog, count.itemId)?.name} ${amount(count.quantity)} ${itemName(catalog, count.itemId)?.unit}`).join(", ")}.\n` : ""}Cash in the drawer ${ksh(parsed.cashMinor)}${parsed.tillMinor !== null ? `, M-Pesa statement ${ksh(parsed.tillMinor)}` : ""}.\nOnce closed, only a manager can reopen it.`,
      };
    }
    case "move": {
      const item = itemName(catalog, parsed.itemId);
      if (!item) return refuse("not_in_book", "That item isn't in the shop book.");
      const what = parsed.move === "received" ? "Delivery in" : parsed.move === "waste" ? "Waste" : "Own use";
      return {
        ok: true, kind,
        payload: { action: "move", day, move: parsed.move, itemId: parsed.itemId, quantity: parsed.quantity, costMinor: parsed.costMinor, paidFrom: parsed.paidFrom },
        summary: `${what}: ${item.name} ${amount(parsed.quantity)} ${item.unit}${parsed.costMinor ? `, cost ${ksh(parsed.costMinor)}${parsed.paidFrom === "cash" ? " from the drawer" : parsed.paidFrom === "mpesa" ? " by M-Pesa" : parsed.paidFrom === "credit" ? " on credit" : " paid by the owner"}` : ""}.`,
      };
    }
    case "expense":
      return {
        ok: true, kind,
        payload: { action: "expense", day, category: parsed.category, amountMinor: parsed.amountMinor, paidFrom: parsed.paidFrom },
        summary: `Money out: ${parsed.category} ${ksh(parsed.amountMinor)}, ${parsed.paidFrom === "cash" ? "from the drawer" : parsed.paidFrom === "mpesa" ? "by M-Pesa" : "paid by the owner"}.`,
      };
    case "cancel_last": {
      const view = await getDay(business.id, day);
      const sale = view.sales.find((entry) => entry.soldBy === staff.userId && !entry.voided);
      if (!sale) return refuse("no_sale", "You have no sale today to cancel.");
      return {
        ok: true, kind,
        payload: { action: "cancel", day, saleId: sale.id, reason: parsed.reason },
        summary: `Cancel your sale at ${sale.soldAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: business.timeZone })}: ${sale.lines.map((line) => `${line.name} ${amount(line.quantity)} ${line.unit}`).join(", ")}, ${ksh(sale.totalMinor)} (${paidLabel(sale.payment, sale.mpesaCode, sale.customer)}).\nWhy: ${parsed.reason}. The owner is told.`,
      };
    }
  }
}

/** A new item and its way of selling it, from WhatsApp (managers): what a small trader needs to start. */
async function prepareItem(business: Business, args: any, catalog: Catalog): Promise<Prepared> {
  const name = typeof args?.name === "string" ? args.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  const unit = typeof args?.unit === "string" && args.unit.trim() ? args.unit.trim().toLowerCase().slice(0, 16) : "piece";
  const price = Number(args?.price);
  const cost = args?.cost === undefined || args?.cost === null ? null : Number(args.cost);
  if (!name || !Number.isFinite(price) || price <= 0) return refuse("invalid_item", "An item needs its name and selling price.");
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) return refuse("invalid_cost", "The cost is what one unit costs you, in shillings.");
  if (catalog.items.some((item) => item.name.toLowerCase() === name.toLowerCase())) return refuse("exists", `${name} is already in the book: change it in the dashboard under Shop book → Set up.`);
  const kind = typeof args?.kind === "string" && /^(retail|wholesale|cooked)$/.test(args.kind) ? args.kind : "retail";
  return {
    ok: true, kind: "shop",
    payload: { action: "item", name, unit, priceMinor: Math.round(price * 100), costMinor: cost === null ? null : Math.round(cost * 100), sellKind: kind },
    summary: `Add to the shop book: ${name}, counted and sold by the ${unit}, at ${ksh(Math.round(price * 100))} per ${unit}${cost !== null ? ` (costs you ${ksh(Math.round(cost * 100))})` : ""}.`,
  };
}

// ── Saving it, on YES ─────────────────────────────────────────────────

/** Saves a confirmed entry; changeId makes a repeated YES save a sale once. */
export async function applyShopChange(business: Business, payload: any, staff: ShopStaff, changeId: string): Promise<{ ok: boolean; message: string }> {
  if (rank(staff) < ROLE_RANK.agent) return { ok: false, message: "The shop book needs an attendant, manager or the owner. Nothing was saved." };
  if (!(await getBook(business.id)).enabled) return { ok: false, message: "The shop book isn't on for this business. Nothing was saved." };
  const manager = isManager(staff);
  const notSaved = (message: string) => ({ ok: false, message: `Not saved: ${message}` });
  if (payload.action === "item") {
    if (!manager) return notSaved("adding items needs a manager or the owner.");
    const item = await saveItem(business.id, { name: payload.name, unit: payload.unit, costMinor: payload.costMinor, lowLevel: null, active: true, position: 999 });
    if (!item) return notSaved("the item couldn't be added.");
    await saveOption(business.id, { stockItemId: item.id, name: payload.name, kind: payload.sellKind, unit: payload.unit, priceMinor: payload.priceMinor, uses: 1, priceOpen: payload.sellKind === "wholesale", active: true, position: 999 });
    return { ok: true, message: `Added ${payload.name}. Record a sale like "${payload.name.toLowerCase()} 2 cash", and count it each morning and at closing.` };
  }
  const refused = dayRefusal(String(payload.day), localDay(business.timeZone), manager);
  if (refused) return notSaved(refused);
  switch (payload.action) {
    case "sale": {
      const lines = (payload.lines as ParsedLine[]).map((line) => ({ optionId: line.optionId, name: line.name, quantity: line.quantity, amountMinor: line.amountMinor, unitPriceMinor: line.unitPriceMinor }));
      const sold = await recordSale(business.id, payload.day, { clientRef: `wa-${changeId}`, payment: payload.payment, mpesaCode: payload.mpesaCode ?? null, customer: payload.customer ?? null, lines }, staff.userId);
      if (!sold.ok) return notSaved(sold.message);
      const view = await getDay(business.id, payload.day);
      const mine = view.sales.filter((sale) => sale.soldBy === staff.userId && !sale.voided);
      return { ok: true, message: `Saved: ${ksh(sold.totalMinor)}. Your sales today: ${ksh(mine.reduce((total, sale) => total + sale.totalMinor, 0))} from ${mine.length}.` };
    }
    case "counts": {
      const saved = await saveCounts(business.id, payload.day, "opening", payload.counts, staff.userId, manager);
      return saved.ok ? { ok: true, message: "Morning count saved. Send sales as they happen, like \"beef 2 cash\"." } : notSaved(saved.message);
    }
    case "move": {
      const added = await addMove(business.id, payload.day, { itemId: payload.itemId, kind: payload.move, quantity: payload.quantity, costMinor: payload.costMinor ?? null, paidFrom: payload.paidFrom ?? null, supplier: null, note: "From WhatsApp" }, staff.userId);
      return added.ok ? { ok: true, message: "Saved." } : notSaved(added.message);
    }
    case "expense": {
      const added = await addExpense(business.id, payload.day, { category: payload.category, amountMinor: payload.amountMinor, paidFrom: payload.paidFrom, note: "From WhatsApp" }, staff.userId);
      return added.ok ? { ok: true, message: "Saved." } : notSaved(added.message);
    }
    case "cancel": {
      const voided = await voidSale(business.id, payload.saleId, payload.reason, staff.userId, manager);
      if (!voided.ok) return notSaved(voided.message);
      tell(business, { what: "voided", day: voided.day, summary: `${staff.name} cancelled a sale of ${ksh(voided.totalMinor)}: "${payload.reason}".`, urgent: false });
      return { ok: true, message: "Cancelled. The owner has been told." };
    }
    case "close": {
      const closed = await closeDay(business.id, payload.day, { counts: payload.counts, cashCountedMinor: payload.cashMinor, tillReportedMinor: payload.tillMinor ?? null, note: null }, staff.userId);
      if (!closed.ok) return notSaved(closed.message);
      const { summary } = closingSummary(closed.view);
      tell(business, { what: "closed", day: payload.day, summary, urgent: true });
      if (manager) return { ok: true, message: `${label(payload.day)} is closed.\n${summary}` };
      const mine = closed.view.sales.filter((sale) => sale.soldBy === staff.userId && !sale.voided);
      return { ok: true, message: `${label(payload.day)} is closed. Thank you: the owner has the day's report. Your sales: ${ksh(mine.reduce((total, sale) => total + sale.totalMinor, 0))} from ${mine.length}.` };
    }
  }
  return notSaved("that isn't something the shop book does.");
}

// ── Reading it back ───────────────────────────────────────────────────

/** Today on WhatsApp: the whole picture for managers; their own sales for an attendant. */
export async function todayText(business: Business, staff: ShopStaff): Promise<string> {
  const today = localDay(business.timeZone);
  const view = await getDay(business.id, today);
  if (!isManager(staff)) {
    const mine = view.sales.filter((sale) => sale.soldBy === staff.userId && !sale.voided);
    const sum = (payment: string) => mine.filter((sale) => sale.payment === payment).reduce((total, sale) => total + sale.totalMinor, 0);
    const counted = Object.keys(view.counts.opening).length > 0;
    return [
      `Your sales today: ${ksh(mine.reduce((total, sale) => total + sale.totalMinor, 0))} from ${mine.length}.`,
      mine.length ? `Cash ${ksh(sum("cash"))} · M-Pesa ${ksh(sum("mpesa"))}${sum("credit") ? ` · credit ${ksh(sum("credit"))}` : ""}.` : "",
      counted ? "Morning count: done." : "Morning count: not yet. Send it like \"morning beef 42 goat 18\".",
      view.closed ? "Today is closed." : "",
    ].filter(Boolean).join("\n");
  }
  return dayText(business, view, true);
}

function dayText(business: Business, view: DayView, live: boolean): string {
  const r = view.reckoning;
  const lines = [
    `${live ? "Today so far" : label(view.day)}: sales ${ksh(r.sales.totalMinor)} from ${r.sales.count}.`,
    `Cash ${ksh(r.sales.byPayment.cash)} · M-Pesa ${ksh(r.sales.byPayment.mpesa)}${r.sales.byPayment.credit ? ` · credit ${ksh(r.sales.byPayment.credit)}` : ""}.`,
  ];
  if (view.closed) {
    lines.push(closingSummary(view).summary);
  } else {
    lines.push(`The drawer should hold ${ksh(r.cash.expectedMinor)} (float ${ksh(r.cash.floatMinor)}${r.cash.expensesMinor ? `, less ${ksh(r.cash.expensesMinor)} paid out` : ""}).`);
    const stock = r.items.filter((item) => item.expected !== null).map((item) => `${item.name} ${amount(item.expected!)} ${item.unit}${item.low ? " (low)" : ""}`);
    if (stock.length) lines.push(`Should be left: ${stock.join(", ")}.`);
    const notCounted = r.items.filter((item) => item.opening === null).map((item) => item.name);
    if (notCounted.length && r.items.length) lines.push(`No morning count for ${notCounted.join(", ")}.`);
  }
  if (r.sales.voided.count) lines.push(`${r.sales.voided.count} cancelled (${ksh(r.sales.voided.totalMinor)}).`);
  return lines.join("\n");
}

export async function onlineText(business: Business): Promise<string> {
  const online = await onlineOrders(business.id, business.timeZone, localDay(business.timeZone));
  return online.count ? `Online orders through Zaina today: ${online.count}, ${ksh(online.totalMinor)}${online.paidMinor ? ` (${ksh(online.paidMinor)} paid)` : ""}.` : "";
}

/** The week, the last 7 days or the month: sales, profit, and what's to explain (managers). */
export async function periodText(business: Business, staff: ShopStaff, period: string): Promise<string> {
  if (!isManager(staff)) return "Profit and the week's figures are for managers and the owner.";
  const today = localDay(business.timeZone);
  const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const from = period === "this_month" ? `${today.slice(0, 8)}01` : period === "this_week" ? addDays(today, -weekday) : addDays(today, -6);
  const name = period === "this_month" ? "This month" : period === "this_week" ? "This week" : "The last 7 days";
  const data = await getPeriod(business.id, from, today);
  if (!data.days) return `${name}: nothing recorded in the shop book yet.`;
  const top = data.items.filter((item) => item.grossMinor !== null && item.out > 0).sort((a, b) => (b.grossMinor ?? 0) - (a.grossMinor ?? 0)).slice(0, 4);
  return [
    `${name} (${data.days} day${data.days === 1 ? "" : "s"}, ${data.closedDays} closed): sales ${ksh(data.salesMinor)}.`,
    `${data.netMinor < 0 ? "Loss" : "Profit"} ${ksh(Math.abs(data.netMinor))}: sales less stock ${ksh(data.costMinor)}, expenses ${ksh(data.expensesMinor)}${data.wasteMinor ? `, waste ${ksh(data.wasteMinor)}` : ""}.`,
    top.length ? `Best: ${top.map((item) => `${item.name} ${ksh(item.grossMinor ?? 0)}${item.perUnitMinor ? ` (${ksh(item.perUnitMinor)}/${item.unit})` : ""}`).join(", ")}.` : "",
    data.cashShortMinor || data.unrecordedMinor ? `To explain: cash short ${ksh(data.cashShortMinor)}, stock gone without a sale ${ksh(data.unrecordedMinor)}.` : data.closedDays ? "Cash and stock matched on the closed days." : "",
    data.missingCost.length ? `Profit leaves out ${data.missingCost.join(", ")}: their cost isn't set.` : "",
  ].filter(Boolean).join("\n");
}

// ── The menu, and what its rows say ───────────────────────────────────

type Row = { id: string; title: string; description: string };

export function menuRows(staff: ShopStaff): Row[] {
  return [
    { id: "shop-today", title: "Today's sales", description: isManager(staff) ? "Sales, cash and stock so far" : "Your sales so far" },
    { id: "shop-sale", title: "Record a sale", description: "How to send a sale" },
    { id: "shop-morning", title: "Morning count", description: "Before the first sale" },
    { id: "shop-stock", title: "Stock in or waste", description: "Deliveries, spoilt, trimmed off" },
    { id: "shop-money", title: "Money out", description: "Transport, charcoal, wages" },
    { id: "shop-close", title: "Close the day", description: "What's left and the cash" },
    { id: "shop-cancel", title: "Cancel a sale", description: "Your last sale, with why" },
    ...(isManager(staff) ? [
      { id: "shop-week", title: "This week", description: "Sales, profit and shortages" },
      { id: "shop-add", title: "Add an item", description: "Something new to sell" },
    ] : []),
  ];
}

const MENU_WORDS = /^\s*(menu|menyu|shop|duka|shop book|help|msaada|start|hi|hello|habari|mambo)\s*[.!?]?\s*$/i;

/** What the shop book answers without the model: the menu, its rows, and the counter's short messages. */
export async function shopReply(business: Business, staff: ShopStaff, text: string, catalog: Catalog):
  Promise<{ kind: "menu"; body: string; rows: Row[] } | { kind: "text"; text: string } | { kind: "prepared"; prepared: Prepared } | null> {
  if (MENU_WORDS.test(text)) {
    return { kind: "menu", body: `${business.name}: the shop book. Choose below, or just send a sale like "${example(catalog)}". You can also ask me anything about the business.`, rows: menuRows(staff) };
  }
  const row = menuRows(staff).find((entry) => entry.title.toLowerCase() === text.trim().toLowerCase());
  if (row) return { kind: "text", text: await rowText(business, staff, row.id, catalog) };
  const parsed = readShopMessage(text, catalog);
  if (!parsed) return null;
  return { kind: "prepared", prepared: await prepareShop(business, staff, parsed, catalog) };
}

function example(catalog: Catalog): string {
  const option = catalog.options.find((entry) => entry.active && entry.stockItemId && !entry.priceOpen);
  return option ? `${option.name.toLowerCase()} 2 cash` : "sold 1200 cash";
}

async function rowText(business: Business, staff: ShopStaff, id: string, catalog: Catalog): Promise<string> {
  const items = catalog.items.filter((item) => item.active);
  const counts = items.length ? items.map((item, index) => `${item.name.toLowerCase()} ${[42, 18, 25, 10][index % 4]}`).join(" ") : "beef 42";
  switch (id) {
    case "shop-today": {
      const online = isManager(staff) ? await onlineText(business) : "";
      return [await todayText(business, staff), online].filter(Boolean).join("\n");
    }
    case "shop-week": return periodText(business, staff, "this_week");
    case "shop-sale": {
      const ways = catalog.options.filter((option) => option.active).slice(0, 8).map((option) => `${option.name} ${option.priceOpen ? "(price agreed)" : `${ksh(option.priceMinor)}/${option.unit}`}`);
      return [
        "Send each sale as it happens:",
        `• ${example(catalog)}`,
        `• ${items[0] ? items[0].name.toLowerCase() : "beef"} ya 500 mpesa SLK4H7XQ2P (by the money, with the M-Pesa code)`,
        `• ${items[0] ? items[0].name.toLowerCase() : "beef"} 3 credit Hotel Baraka (who owes it)`,
        "• sold 1200 cash (just the money)",
        ways.length ? `On sale: ${ways.join(", ")}.` : "",
        "Tap YES to save it.",
      ].filter(Boolean).join("\n");
    }
    case "shop-morning": return items.length ? `Before the first sale, weigh or count everything and send:\nmorning ${counts}\nSend 0 for anything finished.` : "Add items first (managers: \"Add an item\"), then count them each morning.";
    case "shop-stock": return `A delivery: received ${items[0]?.name.toLowerCase() ?? "beef"} 30 for 16500 cash (or owner, mpesa, credit)\nSpoilt or trimmed off: waste ${items[0]?.name.toLowerCase() ?? "beef"} 1.5`;
    case "shop-money": return "Money paid out: paid transport 300\nIt's taken from the drawer, unless you add \"mpesa\" or \"owner\": paid rent 15000 owner";
    case "shop-close": return `At closing, weigh or count what's left, count the cash in the drawer (the float too), and send:\nclose ${counts.replace(/\d+/g, (value) => String(Math.round(Number(value) / 4)))} cash 17700\nAdd "mpesa 22600" if you can see the till statement. The owner gets the day's report.`;
    case "shop-cancel": return "Send: cancel last sale, and why. Like: cancel last sale wrong cut\nThe owner is told.";
    case "shop-add": return "Tell me the item, how you count it and its price, like: \"Add tomatoes, per kg, 120, costs me 80\".";
  }
  return "";
}

// ── For Zaina, when the words need reading ────────────────────────────

export const shopDeclarations: FunctionDeclaration[] = [
  { name: "shop_book", description: "The shop book (the counter's records): today's sales and stock, a period's sales and profit (managers), or the items and ways of selling with their ids.", parameters: { type: Type.OBJECT, properties: { what: { type: Type.STRING, enum: ["today", "this_week", "last_7_days", "this_month", "items"] } }, required: ["what"] } },
  { name: "prepare_shop_sale", description: "Prepare a sale for the shop book. Each line: option_id (from shop_book items) with quantity or amount (the money asked for), unit_price only for a price agreed at the counter; or, for something not in the book, name and amount. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: {
    lines: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { option_id: { type: Type.STRING }, name: { type: Type.STRING }, quantity: { type: Type.NUMBER }, amount: { type: Type.NUMBER, description: "Shillings" }, unit_price: { type: Type.NUMBER, description: "Shillings per unit" } } } },
    payment: { type: Type.STRING, enum: ["cash", "mpesa", "credit"] }, mpesa_code: { type: Type.STRING }, customer: { type: Type.STRING, description: "Who owes it, for credit" },
  }, required: ["lines", "payment"] } },
  { name: "prepare_shop_count", description: "Prepare the morning count: how much of each item is in stock before the first sale. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: { counts: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { item_id: { type: Type.STRING }, quantity: { type: Type.NUMBER } }, required: ["item_id", "quantity"] } } }, required: ["counts"] } },
  { name: "prepare_shop_close", description: "Prepare closing the day: what's left of each item, the cash counted in the drawer (float included), and the M-Pesa statement's total if they have it. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: { counts: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { item_id: { type: Type.STRING }, quantity: { type: Type.NUMBER } }, required: ["item_id", "quantity"] } }, cash: { type: Type.NUMBER }, mpesa: { type: Type.NUMBER } }, required: ["counts", "cash"] } },
  { name: "prepare_shop_stock", description: "Prepare stock in or out that isn't a sale: a delivery received (with what it cost in all, and paid from cash, mpesa, owner or credit), waste, or own use. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: { kind: { type: Type.STRING, enum: ["received", "waste", "own_use"] }, item_id: { type: Type.STRING }, quantity: { type: Type.NUMBER }, cost: { type: Type.NUMBER }, paid_from: { type: Type.STRING, enum: ["cash", "mpesa", "owner", "credit"] } }, required: ["kind", "item_id", "quantity"] } },
  { name: "prepare_shop_expense", description: "Prepare money paid out (transport, charcoal, wages, rent), paid from the drawer (cash), mpesa or the owner. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: { category: { type: Type.STRING }, amount: { type: Type.NUMBER }, paid_from: { type: Type.STRING, enum: ["cash", "mpesa", "owner"] } }, required: ["category", "amount"] } },
  { name: "prepare_shop_cancel_last", description: "Prepare cancelling this person's last sale today, with the reason. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: { reason: { type: Type.STRING } }, required: ["reason"] } },
  { name: "prepare_shop_item", description: "Prepare adding an item to the shop book (managers): its name, how it's counted and sold (kg, piece, bunch), its selling price, and what one unit costs them if they say. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING }, unit: { type: Type.STRING }, price: { type: Type.NUMBER }, cost: { type: Type.NUMBER }, kind: { type: Type.STRING, enum: ["retail", "wholesale", "cooked"] } }, required: ["name", "price"] } },
];

export const SHOP_INSTRUCTIONS = [
  "The shop book is on: the counter's records. The team records sales here (\"beef 2 cash\"), the morning count, deliveries and waste, money paid out, and the evening close. Read with shop_book (today, the week's profit, the items with their ids); record with the prepare_shop_ tools. Nothing is saved until they tap YES: never say it's saved.",
  "Prices come from the book: never invent an item, price, quantity or amount; ask if one is missing. A sale is paid cash, M-Pesa (with its code if they give one) or credit (with who owes it). Something not in the book can be a sale by its amount.",
  "An attendant sees only their own sales: never tell them the cash or stock the book expects (they count blind). Profit and the week are for managers and the owner.",
].join("\n");

const minor = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : null);

/** Runs a shop tool for Zaina: a read, or an entry prepared for YES (made). */
export async function runShopTool(business: Business, staff: ShopStaff, name: string, args: any, catalog: Catalog): Promise<{ result: unknown; prepared?: Extract<Prepared, { ok: true }> }> {
  if (name === "shop_book") {
    const what = String(args?.what ?? "today");
    if (what === "items") {
      return { result: { ok: true, items: catalog.items.filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, unit: item.unit })), ways_to_sell: catalog.options.filter((option) => option.active).map((option) => ({ option_id: option.id, name: option.name, kind: option.kind, unit: option.unit, price: option.priceOpen ? "agreed at the counter" : ksh(option.priceMinor), item_id: option.stockItemId })) } };
    }
    if (what === "today") return { result: { ok: true, text: [await todayText(business, staff), isManager(staff) ? await onlineText(business) : ""].filter(Boolean).join("\n") } };
    return { result: { ok: true, text: await periodText(business, staff, what) } };
  }
  let parsed: Parsed | null = null;
  const counts = (list: unknown) => (Array.isArray(list) ? list : []).map((entry: any) => ({ itemId: String(entry?.item_id ?? ""), quantity: Number(entry?.quantity) }));
  const known = (list: Array<{ itemId: string; quantity: number }>) => list.every((count) => catalog.items.some((item) => item.id === count.itemId) && Number.isFinite(count.quantity) && count.quantity >= 0);
  switch (name) {
    case "prepare_shop_sale": {
      const lines: ParsedLine[] = [];
      for (const line of Array.isArray(args?.lines) ? args.lines : []) {
        const option = line?.option_id ? catalog.options.find((entry) => entry.id === line.option_id) ?? null : line?.name ? findOption(String(line.name), catalog) : null;
        const money = minor(line?.amount);
        if (option) lines.push({ optionId: option.id, ...(money ? { amountMinor: money } : { quantity: Number(line?.quantity) }), ...(minor(line?.unit_price) !== null ? { unitPriceMinor: minor(line.unit_price)! } : {}) });
        else if (money && !(line?.name && findItem(String(line.name), catalog))) lines.push({ name: String(line?.name ?? "Sale").slice(0, 80), amountMinor: money });
        else return { result: { ok: false, error: "unknown_item", message: "That isn't in the shop book: check shop_book items, or record it by its amount." } };
      }
      if (!lines.length) return { result: { ok: false, error: "no_lines", message: "What was sold?" } };
      const payment = ["cash", "mpesa", "credit"].includes(args?.payment) ? args.payment : null;
      if (!payment) return { result: { ok: false, error: "payment_required", message: "Ask how it was paid: cash, M-Pesa or credit." } };
      const code = typeof args?.mpesa_code === "string" ? args.mpesa_code.toUpperCase().replace(/\s/g, "") : null;
      if (code && !/^[A-Z0-9]{8,12}$/.test(code)) return { result: { ok: false, error: "invalid_code", message: "That M-Pesa code doesn't look right: it's 10 letters and numbers." } };
      parsed = { kind: "sale", lines, payment, mpesaCode: code, customer: typeof args?.customer === "string" && args.customer.trim() ? args.customer.trim().slice(0, 80) : null };
      break;
    }
    case "prepare_shop_count": {
      const list = counts(args?.counts);
      if (!list.length || !known(list)) return { result: { ok: false, error: "invalid_counts", message: "Each count needs an item from shop_book items and a quantity." } };
      parsed = { kind: "counts", which: "opening", counts: list };
      break;
    }
    case "prepare_shop_close": {
      const list = counts(args?.counts);
      if (!known(list)) return { result: { ok: false, error: "invalid_counts", message: "Each count needs an item from shop_book items and a quantity." } };
      parsed = { kind: "close", counts: list, cashMinor: minor(args?.cash), tillMinor: minor(args?.mpesa) };
      break;
    }
    case "prepare_shop_stock": {
      const item = catalog.items.find((entry) => entry.id === args?.item_id);
      const quantity = Number(args?.quantity);
      if (!item || !(quantity > 0) || !["received", "waste", "own_use"].includes(args?.kind)) return { result: { ok: false, error: "invalid_stock", message: "Which item (from shop_book items), how much, and whether it came in or was wasted?" } };
      const cost = args?.kind === "received" ? minor(args?.cost) : null;
      parsed = { kind: "move", move: args.kind, itemId: item.id, quantity, costMinor: cost, paidFrom: cost ? (["cash", "mpesa", "owner", "credit"].includes(args?.paid_from) ? args.paid_from : "owner") : null };
      break;
    }
    case "prepare_shop_expense": {
      const money = minor(args?.amount);
      const category = typeof args?.category === "string" ? args.category.trim().slice(0, 40) : "";
      if (!money || money <= 0 || !category) return { result: { ok: false, error: "invalid_expense", message: "What was it for, and how much?" } };
      parsed = { kind: "expense", category: category.charAt(0).toUpperCase() + category.slice(1), amountMinor: money, paidFrom: ["cash", "mpesa", "owner"].includes(args?.paid_from) ? args.paid_from : "cash" };
      break;
    }
    case "prepare_shop_cancel_last": {
      const reason = typeof args?.reason === "string" ? args.reason.trim().slice(0, 200) : "";
      if (reason.length < 3) return { result: { ok: false, error: "reason_required", message: "Ask why the sale is cancelled." } };
      parsed = { kind: "cancel_last", reason };
      break;
    }
    case "prepare_shop_item": {
      if (!isManager(staff)) return { result: { ok: false, error: "needs_manager", message: "Adding items needs a manager or the owner." } };
      const prepared = await prepareItem(business, args, catalog);
      return prepared.ok ? { result: { ok: true }, prepared } : { result: prepared };
    }
    default:
      return { result: { ok: false, error: "unknown_tool" } };
  }
  const prepared = await prepareShop(business, staff, parsed, catalog);
  return prepared.ok ? { result: { ok: true }, prepared } : { result: prepared };
}
