// src/shop/whatsapp.ts
//
// The shop book from WhatsApp, for the team members whose numbers are linked
// (src/owner/assistant.ts): the owner and the attendants write to the
// business's own WhatsApp number, as they already do to change a price.
// Made for the counter: short messages, one question at a time, buttons to
// tap, and replies in Kiswahili or English.
//
//   MENU · MENYU         WhatsApp's own list: today's sales, record a sale, the
//                        morning count, the close, the week (managers), Kiswahili/English
//   beef 2 cash, …       the counter's short messages, read without the model
//                        (words.ts); anything else, Zaina reads (the shop tools here)
//   close · funga        alone: one question at a time ("How much Beef is left?" → 12),
//   morning · asubuhi    then the whole entry to confirm
//   today · leo · mauzo  the day so far, free
//   YES / NO             a tap on WhatsApp's own buttons: the entry is saved only then,
//                        by the server, with the same rules as the dashboard
//
// Attendants count blind here too: their own sales, never the cash or stock
// the book expects. The day's close reaches the owner as an alert (notify.ts),
// and so does a day left open past its reminder time (reminders.ts).

import { Type, type FunctionDeclaration } from "@google/genai";
import type { Business } from "../db/schema.ts";
import { inBusiness } from "../db/tenant.ts";
import type { Prepared } from "../owner/changes.ts";
import { ROLE_RANK } from "../staff/auth.ts";
import { amount, closingSummary, ksh, onlineLine, tell } from "./notify.ts";
import { freshen } from "./online.ts";
import { checkOvernight } from "./stock.ts";
import { priceLine } from "./reckon.ts";
import {
  addDays, addExpense, addMove, closeDay, dayRefusal, getBook, getCatalog, getDay, getPeriod, localDay, onlineWaiting, recordSale, saveCounts, saveItem, saveOption, settleOnline, voidSale,
  type Catalog, type DayView,
} from "./store.ts";
import { findItem, findOption, normalize, readNumber, readPayment, readShopMessage, type Parsed, type ParsedLine } from "./words.ts";

export type Lang = "en" | "sw";
export type ShopStaff = { userId: string; name: string; role: string; lang?: Lang | null };
const rank = (staff: ShopStaff) => ROLE_RANK[staff.role as keyof typeof ROLE_RANK] ?? 0;
const isManager = (staff: ShopStaff) => rank(staff) >= ROLE_RANK.manager;
/** English or Kiswahili, as this person chose. */
const tr = (staff: ShopStaff, en: string, sw: string) => (staff.lang === "sw" ? sw : en);
const label = (day: string, staff?: ShopStaff) => new Date(`${day}T12:00:00Z`).toLocaleDateString(staff?.lang === "sw" ? "sw" : "en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const refuse = (error: string, message: string): Prepared => ({ ok: false, error, message });
const paidLabel = (staff: ShopStaff, payment: string, code: string | null, customer: string | null) =>
  payment === "mpesa" ? `M-Pesa${code ? ` ${code}` : ""}` : payment === "credit" ? tr(staff, `on credit to ${customer}`, `deni kwa ${customer}`) : tr(staff, "cash", "taslimu");
const sales = (staff: ShopStaff, count: number) => tr(staff, `from ${count}`, `(mauzo ${count})`);

/** The shop book, for this person on WhatsApp: on, and they're an attendant or above. */
export async function shopFor(business: Business, staff: ShopStaff): Promise<Catalog | null> {
  if (rank(staff) < ROLE_RANK.agent) return null;
  if (!(await getBook(business.id)).enabled) return null;
  return getCatalog(business.id);
}

/** Kiswahili or English, kept with their linked number. */
export async function setLanguage(businessId: string, userId: string, lang: Lang): Promise<void> {
  await inBusiness((_db, client) => client.query("update staff_whatsapp set language = $3 where business_id = $1 and user_id = $2", [businessId, userId, lang]), businessId);
}

// What the book's own refusals say, in Kiswahili (the dashboard's words otherwise).
const SWAHILI_PROBLEMS: Record<string, string> = {
  mpesa_code_used: "code hiyo ya M-Pesa tayari iko kwenye mauzo mengine.",
  day_closed: "siku hiyo imeshafungwa. Meneja anaweza kuifungua tena.",
  opening_locked: "mauzo yameshaanza, kwa hivyo hesabu ya asubuhi haiwezi kubadilishwa. Mwambie meneja.",
  counts_missing: "hesabu kila bidhaa iliyobaki kwanza.",
  price_fixed: "bei ya bidhaa hii haibadiliki.",
  already_voided: "mauzo hayo yameshafutwa.",
  not_yours: "unaweza kufuta mauzo yako tu.",
  invalid_option: "bidhaa hiyo haipo kwenye daftari.",
};
const problemText = (staff: ShopStaff, problem: { error?: string; message: string }) =>
  staff.lang === "sw" && problem.error && SWAHILI_PROBLEMS[problem.error] ? SWAHILI_PROBLEMS[problem.error] : problem.message;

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

const itemOf = (catalog: Catalog, id: string) => catalog.items.find((item) => item.id === id);
const countsText = (catalog: Catalog, counts: Array<{ itemId: string; quantity: number; parts?: number[] }>) =>
  counts.map((count) => `${itemOf(catalog, count.itemId)?.name} ${amount(count.quantity)} ${itemOf(catalog, count.itemId)?.unit}${count.parts?.length ? ` (${count.parts.map(amount).join(" + ")})` : ""}`).join(", ");

type Settle = { saleId: string; reference: string | null; payment: "cash" | "mpesa" };

/** Each line of a sale as it'll be saved ("Pork (cooked) 0.154 kg × KSh 650 = KSh 100"), and the total; or why it can't be. */
function saleText(staff: ShopStaff, lines: ParsedLine[], catalog: Catalog): { parts: string[]; total: number } | Prepared {
  const parts: string[] = [];
  let total = 0;
  for (const line of lines) {
    if (!line.optionId) {
      parts.push(`${line.name ?? "Sale"}: ${ksh(line.amountMinor ?? 0)}`);
      total += line.amountMinor ?? 0;
      continue;
    }
    const option = catalog.options.find((entry) => entry.id === line.optionId && entry.active);
    if (!option) return refuse("not_in_book", tr(staff, "That isn't for sale in the shop book.", "Hicho hakiuzwi kwenye daftari la duka."));
    if (line.unitPriceMinor !== undefined && !option.priceOpen) return refuse("price_fixed", tr(staff, `${option.name} sells at its set price, ${ksh(option.priceMinor)} per ${option.unit}.`, `${option.name} inauzwa kwa bei yake, ${ksh(option.priceMinor)} kwa ${option.unit}.`));
    const price = priceLine(option, line);
    if (!price) return refuse("invalid_quantity", tr(staff, `How much ${option.name}?`, `${option.name} ngapi?`));
    total += price.totalMinor;
    // Ways that share a name say which one: "Pork (wholesale)".
    const twin = catalog.options.some((entry) => entry.active && entry.id !== option.id && entry.name.trim().toLowerCase() === option.name.trim().toLowerCase());
    const label = twin ? `${option.name} (${tr(staff, option.kind, KIND_SW[option.kind] ?? option.kind)})` : option.name;
    parts.push(`${label} ${amount(price.quantity)} ${option.unit} × ${ksh(price.unitPriceMinor)} = ${ksh(price.totalMinor)}`);
  }
  return { parts, total };
}

export type Entry = Exclude<Parsed, { kind: "guide" | "shelf" | "stock" }>;

export async function prepareShop(business: Business, staff: ShopStaff, parsed: Entry, catalog: Catalog, dayGiven?: string, settles: Settle[] = []): Promise<Prepared> {
  const day = dayGiven ?? await dayFor(business, parsed.kind === "close");
  const kind = "shop" as const;
  switch (parsed.kind) {
    case "sale": {
      if (parsed.payment === null) return refuse("payment_required", tr(staff, "How was it paid? Add cash, mpesa or credit.", "Imelipwa vipi? Ongeza cash, mpesa au deni."));
      const sold = saleText(staff, parsed.lines, catalog);
      if ("ok" in sold) return sold;
      const { parts, total } = sold;
      if (parsed.payment === "credit" && !parsed.customer) return refuse("customer_required", tr(staff, "Who owes it? A sale on credit needs their name.", "Nani anadaiwa? Mauzo ya deni yanahitaji jina lake."));
      if (parsed.paidMinor !== undefined) {
        // Part paid now, the rest owed: saved as two sales of the one item, so the drawer and the debt are each right.
        if (parsed.lines.length !== 1 || !parsed.lines[0].optionId) return refuse("part_paid_one_item", tr(staff, "A part payment goes on one item at a time: send each item as its own sale.", "Malipo ya sehemu ni kwa bidhaa moja kwa wakati: tuma kila bidhaa kama mauzo yake."));
        if (parsed.payment === "credit") return refuse("part_paid_how", tr(staff, `How was the ${ksh(parsed.paidMinor)} paid: cash or M-Pesa?`, `${ksh(parsed.paidMinor)} zililipwa vipi: taslimu au M-Pesa?`));
        if (!(parsed.paidMinor > 0 && parsed.paidMinor < total)) return refuse("part_paid_amount", tr(staff, `The amount paid now should be less than the total, ${ksh(total)}.`, `Kiasi kilicholipwa sasa kiwe chini ya jumla, ${ksh(total)}.`));
        if (!parsed.customer) return refuse("customer_required", tr(staff, `Who owes the other ${ksh(total - parsed.paidMinor)}?`, `Nani anadaiwa ${ksh(total - parsed.paidMinor)} zilizobaki?`));
        return {
          ok: true, kind,
          payload: { action: "sale", day, lines: parsed.lines, payment: parsed.payment, mpesaCode: parsed.mpesaCode, customer: parsed.customer, paidMinor: parsed.paidMinor, totalMinor: total },
          summary: tr(staff,
            `Sale: ${parts.join("; ")}.\nTotal ${ksh(total)}: ${ksh(parsed.paidMinor)} paid now (${paidLabel(staff, parsed.payment, parsed.mpesaCode, null)}), ${ksh(total - parsed.paidMinor)} on credit to ${parsed.customer}.`,
            `Mauzo: ${parts.join("; ")}.\nJumla ${ksh(total)}: ${ksh(parsed.paidMinor)} zimelipwa sasa (${paidLabel(staff, parsed.payment, parsed.mpesaCode, null)}), ${ksh(total - parsed.paidMinor)} deni kwa ${parsed.customer}.`),
        };
      }
      return {
        ok: true, kind,
        payload: { action: "sale", day, lines: parsed.lines, payment: parsed.payment, mpesaCode: parsed.mpesaCode, customer: parsed.customer },
        summary: tr(staff,
          `Sale: ${parts.join("; ")}.\nTotal ${ksh(total)}, ${paidLabel(staff, parsed.payment, parsed.mpesaCode, parsed.customer)}.`,
          `Mauzo: ${parts.join("; ")}.\nJumla ${ksh(total)}, ${paidLabel(staff, parsed.payment, parsed.mpesaCode, parsed.customer)}.`),
      };
    }
    case "counts": {
      const missing = catalog.items.filter((item) => item.active && !parsed.counts.some((count) => count.itemId === item.id)).map((item) => item.name);
      // Counted already today: this replaces it, and says so ("Beef 30 → 20 kg").
      const before = (await getDay(business.id, day)).counts.opening;
      const changed = parsed.counts.filter((count) => before[count.itemId] !== undefined && before[count.itemId] !== count.quantity);
      if (changed.length) {
        const was = changed.map((count) => `${itemOf(catalog, count.itemId)?.name} ${amount(before[count.itemId])} → ${amount(count.quantity)} ${itemOf(catalog, count.itemId)?.unit}`).join(", ");
        return {
          ok: true, kind,
          payload: { action: "counts", day, which: "opening", counts: parsed.counts },
          summary: tr(staff,
            `Correct this morning's count, ${label(day, staff)}: ${was}.\nThis replaces what was counted this morning. For stock that came in since, send NO, then: received ${itemOf(catalog, changed[0].itemId)?.name.toLowerCase()} ${amount(changed[0].quantity)}.`,
            `Badilisha hesabu ya asubuhi, ${label(day, staff)}: ${was}.\nHii inachukua nafasi ya hesabu ya asubuhi. Kwa mzigo ulioingia baadaye, tuma HAPANA, kisha: tumepokea ${itemOf(catalog, changed[0].itemId)?.name.toLowerCase()} ${amount(changed[0].quantity)}.`),
        };
      }
      return {
        ok: true, kind,
        payload: { action: "counts", day, which: "opening", counts: parsed.counts },
        summary: tr(staff,
          `Morning count, ${label(day, staff)}: ${countsText(catalog, parsed.counts)}.${missing.length ? `\nNot counted yet: ${missing.join(", ")}. After YES, send MORNING and I'll ask for ${missing.length === 1 ? "it" : "them"}.` : ""}`,
          `Hesabu ya asubuhi, ${label(day, staff)}: ${countsText(catalog, parsed.counts)}.${missing.length ? `\nBado haijahesabiwa: ${missing.join(", ")}. Baada ya NDIO, tuma ASUBUHI nikuulize.` : ""}`),
      };
    }
    case "close": {
      if (parsed.cashMinor === null) return refuse("cash_required", tr(staff, "How much cash is in the drawer? Send CLOSE and I'll ask you step by step.", "Pesa taslimu kwenye droo ni ngapi? Tuma FUNGA nikuulize hatua kwa hatua."));
      const view = await getDay(business.id, day);
      const missing = catalog.items.filter((item) => item.active && !parsed.counts.some((count) => count.itemId === item.id) && view.counts.closing[item.id] === undefined).map((item) => item.name);
      if (missing.length) return refuse("counts_missing", tr(staff, `Count what's left of ${missing.join(", ")} too, then send the close again.`, `Hesabu pia kilichobaki cha ${missing.join(", ")}, kisha tuma tena.`));
      const left = parsed.counts.length ? countsText(catalog, parsed.counts) : "";
      const collected = settles.map((settle) => `${settle.reference ?? tr(staff, "order", "oda")} ${settle.payment === "cash" ? tr(staff, "cash", "taslimu") : "M-Pesa"}`).join(", ");
      return {
        ok: true, kind,
        payload: { action: "close", day, counts: parsed.counts, cashMinor: parsed.cashMinor, tillMinor: parsed.tillMinor, settles },
        summary: tr(staff,
          `Close ${label(day, staff)}:\n${left ? `Left: ${left}.\n` : ""}${collected ? `Paid on delivery: ${collected}.\n` : ""}Cash in the drawer ${ksh(parsed.cashMinor)}${parsed.tillMinor !== null ? `, M-Pesa statement ${ksh(parsed.tillMinor)}` : ""}.\nOnce closed, only a manager can reopen it.`,
          `Kufunga ${label(day, staff)}:\n${left ? `Iliyobaki: ${left}.\n` : ""}${collected ? `Zimelipwa wakati wa kupeleka: ${collected}.\n` : ""}Pesa taslimu kwenye droo ${ksh(parsed.cashMinor)}${parsed.tillMinor !== null ? `, taarifa ya M-Pesa ${ksh(parsed.tillMinor)}` : ""}.\nIkishafungwa, ni meneja tu anaweza kuifungua tena.`),
      };
    }
    case "move": {
      const item = itemOf(catalog, parsed.itemId);
      if (!item) return refuse("not_in_book", tr(staff, "That item isn't in the shop book.", "Bidhaa hiyo haipo kwenye daftari la duka."));
      const what = parsed.move === "received" ? tr(staff, "Delivery in", "Mzigo umeingia") : parsed.move === "waste" ? tr(staff, "Waste", "Iliyoharibika") : tr(staff, "Own use", "Matumizi ya ndani");
      const paid = parsed.paidFrom === "cash" ? tr(staff, " from the drawer", " kutoka droo") : parsed.paidFrom === "mpesa" ? tr(staff, " by M-Pesa", " kwa M-Pesa") : parsed.paidFrom === "credit" ? tr(staff, " on credit", " kwa deni") : tr(staff, " paid by the owner", " imelipwa na mwenye duka");
      return {
        ok: true, kind,
        payload: { action: "move", day, move: parsed.move, itemId: parsed.itemId, quantity: parsed.quantity, costMinor: parsed.costMinor, paidFrom: parsed.paidFrom },
        summary: `${what}: ${item.name} ${amount(parsed.quantity)} ${item.unit}${parsed.costMinor ? `, ${tr(staff, "cost", "gharama")} ${ksh(parsed.costMinor)}${paid}` : ""}.`,
      };
    }
    case "moves": {
      const what = parsed.move === "received" ? tr(staff, "Delivery in", "Mzigo umeingia") : parsed.move === "waste" ? tr(staff, "Waste", "Iliyoharibika") : tr(staff, "Own use", "Matumizi ya ndani");
      // One cost for several items can't be shared out fairly: each is sent with its own.
      if (parsed.costMinor) return refuse("one_cost", tr(staff,
        `What each cost goes on its own line: send them one at a time, like: received ${itemOf(catalog, parsed.items[0].itemId)?.name.toLowerCase()} ${amount(parsed.items[0].quantity)} for 16500 cash.`,
        `Gharama ya kila moja iende peke yake: tuma moja moja, kama: tumepokea ${itemOf(catalog, parsed.items[0].itemId)?.name.toLowerCase()} ${amount(parsed.items[0].quantity)} kwa 16500 cash.`));
      return {
        ok: true, kind,
        payload: { action: "moves", day, move: parsed.move, items: parsed.items },
        summary: `${what}: ${countsText(catalog, parsed.items)}.`,
      };
    }
    case "expense": {
      const from = parsed.paidFrom === "cash" ? tr(staff, "from the drawer", "kutoka droo") : parsed.paidFrom === "mpesa" ? tr(staff, "by M-Pesa", "kwa M-Pesa") : tr(staff, "paid by the owner", "imelipwa na mwenye duka");
      return {
        ok: true, kind,
        payload: { action: "expense", day, category: parsed.category, amountMinor: parsed.amountMinor, paidFrom: parsed.paidFrom },
        summary: `${tr(staff, "Money out", "Pesa iliyotoka")}: ${parsed.category} ${ksh(parsed.amountMinor)}, ${from}.`,
      };
    }
    case "cancel_last": {
      const view = await getDay(business.id, day);
      const sale = view.sales.find((entry) => entry.soldBy === staff.userId && !entry.voided);
      if (!sale) return refuse("no_sale", tr(staff, "You have no sale today to cancel.", "Huna mauzo leo ya kufuta."));
      const at = sale.soldAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: business.timeZone });
      const what = `${sale.lines.map((line) => `${line.name} ${amount(line.quantity)} ${line.unit}`).join(", ")}, ${ksh(sale.totalMinor)} (${paidLabel(staff, sale.payment, sale.mpesaCode, sale.customer)})`;
      return {
        ok: true, kind,
        payload: { action: "cancel", day, saleId: sale.id, reason: parsed.reason },
        summary: tr(staff,
          `Cancel your sale at ${at}: ${what}.\nWhy: ${parsed.reason}. The owner is told.`,
          `Futa mauzo yako ya saa ${at}: ${what}.\nSababu: ${parsed.reason}. Mwenye duka ataambiwa.`),
      };
    }
  }
}

/** A new item and its way of selling it, from WhatsApp (managers): what a small trader needs to start. */
async function prepareItem(staff: ShopStaff, args: any, catalog: Catalog): Promise<Prepared> {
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
    summary: tr(staff,
      `Add to the shop book: ${name}, counted and sold by the ${unit}, at ${ksh(Math.round(price * 100))} per ${unit}${cost !== null ? ` (costs you ${ksh(Math.round(cost * 100))})` : ""}.`,
      `Ongeza kwenye daftari: ${name}, inahesabiwa na kuuzwa kwa ${unit}, bei ${ksh(Math.round(price * 100))} kwa ${unit}${cost !== null ? ` (inakugharimu ${ksh(Math.round(cost * 100))})` : ""}.`),
  };
}

// ── One question at a time: the morning count and the close ───────────

type Guide = {
  action: "guide"; flow: "opening" | "close"; day: string; total: number;
  queue: string[]; counts: Array<{ itemId: string; quantity: number }>;
  /** Online orders paid on delivery, asked one by one before the cash is counted. */
  collect?: Array<{ saleId: string; reference: string | null; totalMinor: number }>;
  settles?: Settle[];
  cashMinor: number | null; tillMinor: number | null; askTill: boolean;
  /** A morning count started after the day's first sale or delivery: the shelf now, the morning worked back (store.ts). */
  late?: boolean;
};
export type GuideStep =
  | { kind: "ask"; prepared: Extract<Prepared, { ok: true }>; buttons?: Array<{ id: string; title: string }> }
  | { kind: "done"; prepared: Prepared }
  /** Saved straight away: the tap that answered was the confirmation (how a sale was paid). */
  | { kind: "apply"; prepared: Prepared };

// ── A sale sent without how it was paid: one tap asks it, and saves it ──

type PayGuide = { action: "guide"; flow: "pay"; day: string; lines: ParsedLine[]; sale: string };
const payButtons = (staff: ShopStaff) => [{ id: "pay-cash", title: tr(staff, "Cash", "Taslimu") }, { id: "pay-mpesa", title: "M-Pesa" }, { id: "change-no", title: tr(staff, "Cancel", "Hapana") }];

/** "cooked pork 100": the sale worked out at the set price, and how it was paid asked with buttons. */
async function askPayment(business: Business, staff: ShopStaff, parsed: Extract<Parsed, { kind: "sale" }>, catalog: Catalog): Promise<GuideStep> {
  const sold = saleText(staff, parsed.lines, catalog);
  if ("ok" in sold) return { kind: "done", prepared: sold };
  const day = await dayFor(business, false);
  const sale = tr(staff, `Sale: ${sold.parts.join("; ")}.\nTotal ${ksh(sold.total)}.`, `Mauzo: ${sold.parts.join("; ")}.\nJumla ${ksh(sold.total)}.`);
  const guide: PayGuide = { action: "guide", flow: "pay", day, lines: parsed.lines, sale };
  return payQuestion(staff, guide, "");
}

function payQuestion(staff: ShopStaff, guide: PayGuide, lead: string): GuideStep {
  const summary = `${lead ? `${lead}\n\n` : ""}${guide.sale}\n${tr(staff,
    "How was it paid? Tap Cash or M-Pesa to save it. For credit, send \"credit\" and their name.",
    "Imelipwa vipi? Bonyeza Taslimu au M-Pesa kuhifadhi. Kwa deni, tuma \"deni\" na jina lake.")}`;
  return { kind: "ask", prepared: { ok: true, kind: "shop", payload: guide, summary }, buttons: payButtons(staff) };
}

async function answerPay(business: Business, staff: ShopStaff, guide: PayGuide, text: string, catalog: Catalog): Promise<GuideStep | null> {
  const paid = readPayment(text);
  if (!paid) {
    // Something else they meant to send: the question ends, and it's read as usual.
    if (readShopMessage(text, catalog) || MENU_WORDS.test(text) || keywordRow(text, staff)) return null;
    return payQuestion(staff, guide, tr(staff, "Cash, M-Pesa, or credit with a name, please.", "Taslimu, M-Pesa, au deni na jina, tafadhali."));
  }
  if (paid.payment === "credit" && !paid.customer) return payQuestion(staff, guide, tr(staff, "Who owes it? Send \"credit\" and their name, like: credit Hotel Baraka.", "Nani anadaiwa? Tuma \"deni\" na jina lake, kama: deni Hotel Baraka."));
  return { kind: "apply", prepared: await prepareShop(business, staff, { kind: "sale", lines: guide.lines, ...paid }, catalog, guide.day) };
}

const SKIP = /^(skip|ruka|sina|sijui|no statement)$/;
const PAID_CASH = /^(cash|kash|kesh|taslimu|in cash)$/;
const PAID_MPESA = /^(mpesa|till|by mpesa)$/;
const NOT_YET = /^(not yet|bado|not paid|haijalipwa)$/;

function question(staff: ShopStaff, guide: Guide, catalog: Catalog): GuideStep {
  const title = guide.flow === "opening" ? tr(staff, "Morning count", "Hesabu ya asubuhi") : tr(staff, `Closing ${label(guide.day, staff)}`, `Kufunga ${label(guide.day, staff)}`);
  const save = (summary: string, buttons?: Array<{ id: string; title: string }>): GuideStep => ({ kind: "ask", prepared: { ok: true, kind: "shop", payload: guide, summary }, buttons });
  if (guide.queue.length) {
    const item = itemOf(catalog, guide.queue[0])!;
    const step = guide.total - guide.queue.length + 1;
    const late = guide.late && step === 1 ? tr(staff,
      "Sales are already in today's book, so count what's on the shelf now: I'll add back what's been sold since the morning.\n",
      "Mauzo yameshaanza leo, kwa hivyo hesabu kilichopo sasa: nitaongeza kilichouzwa tangu asubuhi.\n") : "";
    return save(tr(staff,
      `${title} (${step} of ${guide.total})\n${late}How much ${item.name} ${guide.flow === "opening" ? "do you have" : "is left"}, in ${item.unit}?\nSend a number, like 12 or 0.5. Send 0 if there's none.`,
      `${title} (${step} kati ya ${guide.total})\n${late}${item.name} ${guide.flow === "opening" ? "iko" : "imebaki"} ${item.unit} ngapi?\nTuma namba, kama 12 au 0.5. Tuma 0 kama hakuna.`));
  }
  if (guide.collect?.length) {
    const order = guide.collect[0];
    return save(tr(staff,
      `${title}\nOnline order ${order.reference ?? ""} (${ksh(order.totalMinor)}) was to be paid on delivery. How was it paid?`,
      `${title}\nOda ya mtandaoni ${order.reference ?? ""} (${ksh(order.totalMinor)}) ilikuwa ilipwe wakati wa kupeleka. Ililipwa vipi?`),
      [{ id: "paid-cash", title: tr(staff, "Cash", "Taslimu") }, { id: "paid-mpesa", title: "M-Pesa" }, { id: "paid-not-yet", title: tr(staff, "Not yet", "Bado") }]);
  }
  if (guide.cashMinor === null) {
    return save(tr(staff,
      `${title}\nNow count the cash in the drawer, the float too. How many shillings?\nSend a number, like 17700.`,
      `${title}\nSasa hesabu pesa taslimu kwenye droo, pamoja na float. Ni shilingi ngapi?\nTuma namba, kama 17700.`));
  }
  return save(tr(staff,
    `${title}\nLast one: the M-Pesa total on today's till statement? Send the number, or tap Skip if you can't see it.`,
    `${title}\nSwali la mwisho: jumla ya M-Pesa kwenye taarifa ya leo ni ngapi? Tuma namba, au bonyeza Ruka kama huioni.`),
    [{ id: "guide-skip", title: tr(staff, "Skip", "Ruka") }]);
}

// ── Stock in the day: what came in, and what's on the shelf ───────────

/** Whether this morning's count is in (for these items, or any). */
async function countedToday(business: Business, counts: Array<{ itemId: string }> | null): Promise<boolean> {
  const opening = (await getDay(business.id, localDay(business.timeZone))).counts.opening;
  return counts ? counts.some((count) => opening[count.itemId] !== undefined) : Object.keys(opening).length > 0;
}

type WhatGuide = { action: "guide"; flow: "what"; day: string; counts: Array<{ itemId: string; quantity: number }> };
const whatButtons = (staff: ShopStaff) => [{ id: "what-in", title: tr(staff, "Came in", "Mzigo umeingia") }, { id: "what-shelf", title: tr(staff, "On the shelf now", "Kilichopo sasa") }, { id: "change-no", title: tr(staff, "Cancel", "Hapana") }];
const CAME_IN = /^(came in|mzigo umeingia|mzigo|delivery|received|in|imeingia|imefika|delivered|new stock|added)$/;
const ON_SHELF = /^(on the shelf now|on the shelf|kilichopo sasa|kilichopo|iliyopo|shelf|now|sasa|left|imebaki)$/;

/** "stock pork 20" after the morning count: stock that came in, or what's on the shelf now? Asked with buttons. */
function whatQuestion(business: Business, staff: ShopStaff, counts: WhatGuide["counts"], catalog: Catalog, lead: string): GuideStep {
  const guide: WhatGuide = { action: "guide", flow: "what", day: localDay(business.timeZone), counts };
  const first = counts[0];
  const name = itemOf(catalog, first.itemId)?.name.toLowerCase() ?? "";
  const summary = `${lead ? `${lead}\n\n` : ""}${countsText(catalog, counts)}.\n${tr(staff,
    "This morning's count is already in. Is this stock that came in, or what's on the shelf now?",
    "Hesabu ya asubuhi imeshafanyika. Huu ni mzigo ulioingia, au ndicho kilichopo kwenye rafu sasa?")}${isManager(staff) ? `\n${tr(staff,
    `To correct this morning's count instead, send: morning ${name} ${amount(first.quantity)}`,
    `Kubadilisha hesabu ya asubuhi badala yake, tuma: asubuhi ${name} ${amount(first.quantity)}`)}` : ""}`;
  return { kind: "ask", prepared: { ok: true, kind: "shop", payload: guide, summary }, buttons: whatButtons(staff) };
}

async function answerWhat(business: Business, staff: ShopStaff, guide: WhatGuide, text: string, catalog: Catalog): Promise<GuideStep | null> {
  const said = normalize(text);
  if (CAME_IN.test(said)) {
    const entry: Entry = guide.counts.length > 1
      ? { kind: "moves", move: "received", items: guide.counts, costMinor: null, paidFrom: null }
      : { kind: "move", move: "received", itemId: guide.counts[0].itemId, quantity: guide.counts[0].quantity, costMinor: null, paidFrom: null };
    return { kind: "done", prepared: await prepareShop(business, staff, entry, catalog, guide.day) };
  }
  if (ON_SHELF.test(said)) return { kind: "done", prepared: refuse("checked", await shelfText(business, staff, guide.counts, catalog)) };
  // Something else they meant to send: the question ends, and it's read as usual.
  if (readShopMessage(text, catalog) || MENU_WORDS.test(text) || keywordRow(text, staff)) return null;
  return whatQuestion(business, staff, guide.counts, catalog, tr(staff, "Tap Came in or On the shelf now, or NO to stop.", "Bonyeza Mzigo umeingia au Kilichopo sasa, au HAPANA kusimamisha."));
}

/** What should be on the shelf now, by the book: for managers; an attendant counts blind. */
export async function stockText(business: Business, staff: ShopStaff, catalog: Catalog): Promise<string> {
  const first = catalog.items.find((item) => item.active)?.name.toLowerCase() ?? "beef";
  if (!isManager(staff)) return tr(staff,
    `The stock figures are for the owner and managers. You count it each morning (send MORNING) and when you close (send CLOSE).\nStock that came in: received ${first} 30`,
    `Hesabu za stoki ni za mwenye duka na meneja. Wewe unahesabu kila asubuhi (tuma ASUBUHI) na wakati wa kufunga (tuma FUNGA).\nMzigo ulioingia: tumepokea ${first} 30`);
  await freshen(business);
  const view = await getDay(business.id, localDay(business.timeZone));
  const items = view.reckoning.items;
  if (!items.length) return tr(staff, "There's nothing in the shop book yet: add the shop's items first.", "Hakuna kitu kwenye daftari bado: ongeza bidhaa za duka kwanza.");
  const known = items.filter((item) => item.onHand !== null);
  const lines = known.map((item) => `• ${item.name} ${amount(item.onHand!)} ${item.unit}${item.low ? tr(staff, " (low)", " (chache)") : ""}${item.received ? tr(staff, `, ${amount(item.received)} came in today`, `, ${amount(item.received)} imeingia leo`) : ""}`);
  const unknown = items.filter((item) => item.onHand === null).map((item) => item.name);
  return [
    tr(staff, "Stock now, by the book (what should be on the shelf):", "Stoki sasa, kwa daftari (kinachopaswa kuwa kwenye rafu):"),
    ...lines,
    unknown.length ? tr(staff, `No count yet for ${unknown.join(", ")}: send MORNING to count.`, `Bado haijahesabiwa: ${unknown.join(", ")}. Tuma ASUBUHI kuhesabu.`) : "",
    view.closed ? tr(staff, "Today is closed.", "Leo imefungwa.") : tr(staff,
      `To check the shelf, count it and send, like: ${first} 12 left`,
      `Kukagua rafu, hesabu kisha tuma, kama: ${first} imebaki 12`),
  ].filter(Boolean).join("\n");
}

/** "pork 5 left": checked against the book for a manager; nothing is saved. */
async function shelfText(business: Business, staff: ShopStaff, counts: Array<{ itemId: string; quantity: number }>, catalog: Catalog): Promise<string> {
  const first = itemOf(catalog, counts[0].itemId)?.name.toLowerCase() ?? "";
  if (!isManager(staff)) return tr(staff,
    `Nothing was saved: what's left is counted when you close. At closing time, send CLOSE.\nStock that came in: received ${first} ${amount(counts[0].quantity)}`,
    `Hakuna kilichohifadhiwa: kilichobaki kinahesabiwa wakati wa kufunga. Wakati wa kufunga, tuma FUNGA.\nMzigo ulioingia: tumepokea ${first} ${amount(counts[0].quantity)}`);
  await freshen(business);
  const items = (await getDay(business.id, localDay(business.timeZone))).reckoning.items;
  const lines = counts.map((count) => {
    const item = items.find((entry) => entry.id === count.itemId);
    const name = item?.name ?? itemOf(catalog, count.itemId)?.name ?? "";
    const unit = item?.unit ?? itemOf(catalog, count.itemId)?.unit ?? "";
    const shelf = `${amount(count.quantity)} ${unit}`;
    if (!item || item.onHand === null) return tr(staff, `${name}: ${shelf} on the shelf. There's no count to check it against yet: send MORNING.`, `${name}: ${shelf} kwenye rafu. Hakuna hesabu ya kulinganisha bado: tuma ASUBUHI.`);
    const diff = Math.round((count.quantity - item.onHand) * 1000) / 1000;
    if (diff === 0) return tr(staff, `${name}: ${shelf}, just as the book expects.`, `${name}: ${shelf}, sawa na daftari.`);
    if (diff > 0) return tr(staff,
      `${name}: ${shelf} on the shelf, ${amount(diff)} ${unit} more than the book's ${amount(item.onHand)}. Stock that came in? Send: received ${name.toLowerCase()} ${amount(diff)}`,
      `${name}: ${shelf} kwenye rafu, ${amount(diff)} ${unit} zaidi ya ${amount(item.onHand)} za daftari. Mzigo ulioingia? Tuma: tumepokea ${name.toLowerCase()} ${amount(diff)}`);
    return tr(staff,
      `${name}: ${shelf} on the shelf, ${amount(-diff)} ${unit} less than the book's ${amount(item.onHand)}. A sale, waste or own use not recorded yet?`,
      `${name}: ${shelf} kwenye rafu, ${amount(-diff)} ${unit} pungufu ya ${amount(item.onHand)} za daftari. Mauzo, uharibifu au matumizi ambayo hayajarekodiwa?`);
  });
  return [...lines, tr(staff, "Nothing was saved. At closing, send CLOSE to count the day.", "Hakuna kilichohifadhiwa. Wakati wa kufunga, tuma FUNGA kuhesabu siku.")].join("\n");
}

/** Starts the morning count or the close: what's known is kept, the rest is asked. */
export async function startGuide(business: Business, staff: ShopStaff, parsed: Extract<Parsed, { kind: "guide" }>, catalog: Catalog): Promise<GuideStep> {
  const items = catalog.items.filter((item) => item.active);
  await freshen(business);
  const day = await dayFor(business, parsed.flow === "close");
  const view = await getDay(business.id, day);
  if (view.closed) return { kind: "done", prepared: refuse("day_closed", tr(staff, `${label(day, staff)} is already closed.`, `${label(day, staff)} imeshafungwa.`)) };
  if (parsed.flow === "opening") {
    if (!items.length) return { kind: "done", prepared: refuse("no_items", tr(staff, "There's nothing to count yet: a manager adds the shop's items first.", "Hakuna cha kuhesabu bado: meneja aongeze bidhaa za duka kwanza.")) };
    if (!isManager(staff) && view.sales.some((sale) => !sale.voided) && Object.keys(view.counts.opening).length) {
      return { kind: "done", prepared: refuse("opening_locked", tr(staff, "Sales have started, so the morning count can't change now. Ask a manager to correct it.", SWAHILI_PROBLEMS.opening_locked)) };
    }
  }
  const known = new Set(parsed.counts.map((count) => count.itemId));
  const queue = items.filter((item) => !known.has(item.id) && (parsed.flow === "opening" ? view.counts.opening[item.id] === undefined : view.counts.closing[item.id] === undefined)).map((item) => item.id);
  if (parsed.flow === "opening" && !queue.length && !parsed.counts.length) {
    const name = items[0]?.name.toLowerCase() ?? "";
    return { kind: "done", prepared: refuse("counted", tr(staff,
      `This morning's count is done for every item.${isManager(staff) ? ` To correct one, send: morning ${name} 20` : ""}`,
      `Hesabu ya asubuhi imefanyika kwa kila bidhaa.${isManager(staff) ? ` Kubadilisha moja, tuma: asubuhi ${name} 20` : ""}`)) };
  }
  const guide: Guide = {
    action: "guide", flow: parsed.flow, day, total: queue.length, queue, counts: parsed.counts,
    collect: parsed.flow === "close" ? view.sales.filter((sale) => sale.channel === "online" && sale.payment === "on_delivery" && !sale.voided).map((sale) => ({ saleId: sale.id, reference: sale.orderReference, totalMinor: sale.totalMinor })) : [],
    settles: [],
    cashMinor: parsed.flow === "close" ? parsed.cashMinor : 0, tillMinor: parsed.tillMinor,
    late: parsed.flow === "opening" && !Object.keys(view.counts.opening).length && (view.sales.some((sale) => !sale.voided) || view.moves.length > 0),
    askTill: parsed.flow === "close" && parsed.tillMinor === null && view.sales.some((sale) => !sale.voided && sale.payment === "mpesa"),
  };
  return next(business, staff, guide, catalog);
}

async function next(business: Business, staff: ShopStaff, guide: Guide, catalog: Catalog): Promise<GuideStep> {
  if (guide.queue.length || guide.collect?.length || guide.cashMinor === null || guide.askTill) return question(staff, guide, catalog);
  const parsed = guide.flow === "opening"
    ? { kind: "counts" as const, which: "opening" as const, counts: guide.counts }
    : { kind: "close" as const, counts: guide.counts, cashMinor: guide.cashMinor, tillMinor: guide.tillMinor };
  return { kind: "done", prepared: await prepareShop(business, staff, parsed, catalog, guide.day, guide.settles ?? []) };
}

/**
 * "cash", "mpesa QJK…", "credit Jose" while a sale waits for YES: that sale,
 * with this payment, asked again. Null when it's something else.
 */
export async function amendSale(business: Business, staff: ShopStaff, payload: any, text: string, catalog: Catalog): Promise<ShopReply | null> {
  if (payload?.action !== "sale" || /\d/.test(text.replace(/\b(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{10}\b/gi, ""))) return null;
  const paid = readPayment(text);
  if (!paid) return null;
  const sale: Entry = typeof payload.paidMinor === "number" && paid.payment !== "credit"
    ? { kind: "sale", lines: payload.lines, payment: paid.payment, mpesaCode: paid.mpesaCode, customer: payload.customer, paidMinor: payload.paidMinor }
    : { kind: "sale", lines: payload.lines, ...paid };
  return { kind: "prepared", prepared: await prepareShop(business, staff, sale, catalog, payload.day) };
}

/** Their answer to the question waiting; null when the message is something else (a sale, the menu), which ends the questions. */
export async function answerGuide(business: Business, staff: ShopStaff, payload: unknown, text: string, catalog: Catalog): Promise<GuideStep | null> {
  if ((payload as { flow?: string }).flow === "pay") return answerPay(business, staff, payload as PayGuide, text, catalog);
  if ((payload as { flow?: string }).flow === "what") return answerWhat(business, staff, payload as WhatGuide, text, catalog);
  const guide = payload as Guide;
  const value = readNumber(text);
  if (guide.queue.length && value !== null) {
    guide.counts = [...guide.counts.filter((count) => count.itemId !== guide.queue[0]), { itemId: guide.queue[0], quantity: Math.round(value * 1000) / 1000 }];
    guide.queue = guide.queue.slice(1);
    return next(business, staff, guide, catalog);
  }
  if (!guide.queue.length && guide.collect?.length) {
    const said = normalize(text);
    const paid = PAID_CASH.test(said) ? "cash" : PAID_MPESA.test(said) ? "mpesa" : NOT_YET.test(said) ? "later" : null;
    if (paid) {
      const [order, ...rest] = guide.collect;
      guide.collect = rest;
      if (paid !== "later") {
        guide.settles = [...(guide.settles ?? []), { saleId: order.saleId, reference: order.reference, payment: paid }];
        // Paid to the till: its statement is worth asking for.
        if (paid === "mpesa" && guide.tillMinor === null) guide.askTill = true;
      }
      return next(business, staff, guide, catalog);
    }
  }
  if (!guide.queue.length && !guide.collect?.length && guide.cashMinor === null && value !== null) {
    guide.cashMinor = Math.round(value * 100);
    return next(business, staff, guide, catalog);
  }
  if (!guide.queue.length && !guide.collect?.length && guide.cashMinor !== null && guide.askTill && (value !== null || SKIP.test(normalize(text)))) {
    guide.tillMinor = value === null ? null : Math.round(value * 100);
    guide.askTill = false;
    return next(business, staff, guide, catalog);
  }
  // Something else they meant to send: the questions end, and it's read as usual.
  if (readShopMessage(text, catalog) || MENU_WORDS.test(text) || keywordRow(text, staff)) return null;
  const again = question(staff, guide, catalog);
  if (again.kind !== "ask") return again;
  return { ...again, prepared: { ...again.prepared, summary: `${tr(staff, "Just the number, please, or NO to stop.", "Tuma namba tu, au HAPANA kusimamisha.")}\n\n${again.prepared.summary}` } };
}

/** The question waiting, asked again as it was, buttons and all. */
export function guideAgain(staff: ShopStaff, payload: unknown, catalog: Catalog, business?: Business): GuideStep {
  const flow = (payload as { flow?: string }).flow;
  if (flow === "what" && business) return whatQuestion(business, staff, (payload as WhatGuide).counts, catalog, "");
  return flow === "pay" ? payQuestion(staff, payload as PayGuide, "") : question(staff, payload as Guide, catalog);
}
/** For the next reply, when another message ends a payment question: the sale it was for wasn't saved. */
export function unpaidNote(staff: ShopStaff, payload: unknown): string | null {
  const guide = payload as Partial<PayGuide>;
  if (guide.flow !== "pay" || !guide.sale) return null;
  const sale = guide.sale.split("\n")[0].replace(/^(Sale|Mauzo): /, "").replace(/\.$/, "");
  return tr(staff, `Not saved, as no payment was chosen: ${sale}. Send it again with cash or mpesa if it was sold.`, `Haijahifadhiwa, kwa sababu malipo hayakuchaguliwa: ${sale}. Itume tena na cash au mpesa kama iliuzwa.`);
}

export const isGuide = (payload: unknown) => typeof payload === "object" && payload !== null && (payload as { action?: string }).action === "guide";
export const guideQuestion = (summary: string) => summary;

// ── Saving it, on YES ─────────────────────────────────────────────────

/** Saves a confirmed entry; changeId makes a repeated YES save a sale once. Then the online menu's stock follows the shelf. */
export async function applyShopChange(business: Business, payload: any, staff: ShopStaff, changeId: string): Promise<{ ok: boolean; message: string }> {
  const result = await saveShopChange(business, payload, staff, changeId);
  if (result.ok) void freshen(business);
  return result;
}

async function saveShopChange(business: Business, payload: any, staff: ShopStaff, changeId: string): Promise<{ ok: boolean; message: string }> {
  if (rank(staff) < ROLE_RANK.agent) return { ok: false, message: tr(staff, "The shop book needs an attendant, manager or the owner. Nothing was saved.", "Daftari la duka ni la wahudumu, meneja au mwenye duka. Hakuna kilichohifadhiwa.") };
  if (!(await getBook(business.id)).enabled) return { ok: false, message: tr(staff, "The shop book isn't on for this business. Nothing was saved.", "Daftari la duka halijawashwa kwa biashara hii. Hakuna kilichohifadhiwa.") };
  const manager = isManager(staff);
  const notSaved = (problem: string | { error?: string; message: string }) => ({ ok: false, message: `${tr(staff, "Not saved", "Haijahifadhiwa")}: ${typeof problem === "string" ? problem : problemText(staff, problem)}` });
  const mine = (view: DayView) => view.sales.filter((sale) => sale.soldBy === staff.userId && !sale.voided);
  const total = (list: DayView["sales"]) => ksh(list.reduce((sum, sale) => sum + sale.totalMinor, 0));
  if (payload.action === "item") {
    if (!manager) return notSaved(tr(staff, "adding items needs a manager or the owner.", "kuongeza bidhaa ni kazi ya meneja au mwenye duka."));
    const item = await saveItem(business.id, { name: payload.name, unit: payload.unit, costMinor: payload.costMinor, lowLevel: null, active: true, position: 999 });
    if (!item) return notSaved(tr(staff, "the item couldn't be added.", "bidhaa haikuweza kuongezwa."));
    await saveOption(business.id, { stockItemId: item.id, name: payload.name, kind: payload.sellKind, unit: payload.unit, priceMinor: payload.priceMinor, uses: 1, priceOpen: payload.sellKind === "wholesale", active: true, position: 999 });
    return { ok: true, message: tr(staff,
      `Added ${payload.name}. Record a sale like "${payload.name.toLowerCase()} 2 cash", and count it each morning and at closing.`,
      `${payload.name} imeongezwa. Rekodi mauzo kama "${payload.name.toLowerCase()} 2 cash", na uihesabu kila asubuhi na wakati wa kufunga.`) };
  }
  const refused = dayRefusal(String(payload.day), localDay(business.timeZone), manager);
  if (refused) return notSaved(refused);
  switch (payload.action) {
    case "sale": {
      const lines = (payload.lines as ParsedLine[]).map((line) => ({ optionId: line.optionId, name: line.name, quantity: line.quantity, amountMinor: line.amountMinor, unitPriceMinor: line.unitPriceMinor }));
      if (typeof payload.paidMinor === "number" && typeof payload.totalMinor === "number") {
        // By the money, each part: the shillings are exact, the stock between them the whole quantity.
        const [line] = lines;
        const part = (amountMinor: number) => [{ optionId: line.optionId, amountMinor, unitPriceMinor: line.unitPriceMinor }];
        const paid = await recordSale(business.id, payload.day, { clientRef: `wa-${changeId}`, payment: payload.payment, mpesaCode: payload.mpesaCode ?? null, customer: null, lines: part(payload.paidMinor) }, staff.userId);
        if (!paid.ok) return notSaved(paid);
        const owed = await recordSale(business.id, payload.day, { clientRef: `wa-${changeId}-credit`, payment: "credit", mpesaCode: null, customer: payload.customer, lines: part(payload.totalMinor - payload.paidMinor) }, staff.userId);
        if (!owed.ok) return notSaved(owed);
        const theirs = mine(await getDay(business.id, payload.day));
        return { ok: true, message: tr(staff,
          `Saved: ${ksh(payload.totalMinor)}, ${ksh(payload.paidMinor)} paid and ${ksh(payload.totalMinor - payload.paidMinor)} on credit to ${payload.customer}. Your sales today: ${total(theirs)} ${sales(staff, theirs.length)}.`,
          `Imehifadhiwa: ${ksh(payload.totalMinor)}, ${ksh(payload.paidMinor)} zimelipwa na ${ksh(payload.totalMinor - payload.paidMinor)} deni kwa ${payload.customer}. Mauzo yako ya leo: ${total(theirs)} ${sales(staff, theirs.length)}.`) };
      }
      const sold = await recordSale(business.id, payload.day, { clientRef: `wa-${changeId}`, payment: payload.payment, mpesaCode: payload.mpesaCode ?? null, customer: payload.customer ?? null, lines }, staff.userId);
      if (!sold.ok) return notSaved(sold);
      const view = await getDay(business.id, payload.day);
      const theirs = mine(view);
      // Sold before the morning count: a reminder, so the day's sums have a start.
      const uncounted = lines.some((line) => line.optionId) && !Object.keys(view.counts.opening).length;
      return { ok: true, message: tr(staff,
        `Saved: ${ksh(sold.totalMinor)}. Your sales today: ${total(theirs)} ${sales(staff, theirs.length)}.${uncounted ? "\nThe morning count isn't done yet: send MORNING when you can, and count what's on the shelf then. I'll add back what's been sold." : ""}`,
        `Imehifadhiwa: ${ksh(sold.totalMinor)}. Mauzo yako ya leo: ${total(theirs)} ${sales(staff, theirs.length)}.${uncounted ? "\nHesabu ya asubuhi bado: tuma ASUBUHI ukipata nafasi, uhesabu kilichopo wakati huo. Nitaongeza kilichouzwa." : ""}`) };
    }
    case "counts": {
      const saved = await saveCounts(business.id, payload.day, "opening", payload.counts, staff.userId, manager);
      if (!saved.ok) return notSaved(saved);
      // Less than last night: the owner hears at once; an attendant counts blind, so isn't told.
      const gone = await checkOvernight(business, payload.day, staff.name);
      const catalog = saved.addedBack.length ? await getCatalog(business.id) : null;
      const back = catalog ? saved.addedBack.map((entry) => `${itemOf(catalog, entry.itemId)?.name} ${amount(entry.counted)} → ${amount(entry.opening)} ${itemOf(catalog, entry.itemId)?.unit}`).join(", ") : "";
      const book = catalog ?? await getCatalog(business.id);
      const message = tr(staff,
        `Morning count saved.${back ? ` Sales had started, so what's been sold since was added back: ${back} this morning.` : ""} Now send each sale as it happens, like "${shopExample(book)}".`,
        `Hesabu ya asubuhi imehifadhiwa.${back ? ` Mauzo yalikuwa yameanza, kwa hivyo kilichouzwa kimeongezwa: ${back} asubuhi.` : ""} Sasa tuma kila mauzo yanapotokea, kama "${shopExample(book)}".`);
      return { ok: true, message: manager && gone ? `${message}\n\n${gone}` : message };
    }
    case "move": {
      const added = await addMove(business.id, payload.day, { itemId: payload.itemId, kind: payload.move, quantity: payload.quantity, costMinor: payload.costMinor ?? null, paidFrom: payload.paidFrom ?? null, supplier: null, note: "From WhatsApp" }, staff.userId);
      return added.ok ? { ok: true, message: tr(staff, "Saved.", "Imehifadhiwa.") } : notSaved(added);
    }
    case "moves": {
      for (const entry of payload.items as Array<{ itemId: string; quantity: number }>) {
        const added = await addMove(business.id, payload.day, { itemId: entry.itemId, kind: payload.move, quantity: entry.quantity, costMinor: null, paidFrom: null, supplier: null, note: "From WhatsApp" }, staff.userId);
        if (!added.ok) return notSaved(added);
      }
      return { ok: true, message: tr(staff, "Saved.", "Imehifadhiwa.") };
    }
    case "expense": {
      const added = await addExpense(business.id, payload.day, { category: payload.category, amountMinor: payload.amountMinor, paidFrom: payload.paidFrom, note: "From WhatsApp" }, staff.userId);
      return added.ok ? { ok: true, message: tr(staff, "Saved.", "Imehifadhiwa.") } : notSaved(added);
    }
    case "cancel": {
      const voided = await voidSale(business.id, payload.saleId, payload.reason, staff.userId, manager);
      if (!voided.ok) return notSaved(voided);
      tell(business, { what: "voided", day: voided.day, summary: `${staff.name} cancelled a sale of ${ksh(voided.totalMinor)}: "${payload.reason}".`, urgent: false });
      return { ok: true, message: tr(staff, "Cancelled. The owner has been told.", "Imefutwa. Mwenye duka ameambiwa.") };
    }
    case "close": {
      for (const settle of (payload.settles ?? []) as Settle[]) await settleOnline(business.id, settle.saleId, settle.payment);
      await freshen(business);
      const closed = await closeDay(business.id, payload.day, { counts: payload.counts, cashCountedMinor: payload.cashMinor, tillReportedMinor: payload.tillMinor ?? null, note: null }, staff.userId);
      if (!closed.ok) return notSaved(closed);
      const { summary } = closingSummary(closed.view);
      tell(business, { what: "closed", day: payload.day, summary, urgent: true });
      if (manager) return { ok: true, message: `${tr(staff, `${label(payload.day, staff)} is closed.`, `${label(payload.day, staff)} imefungwa.`)}\n${summary}` };
      const theirs = mine(closed.view);
      return { ok: true, message: tr(staff,
        `${label(payload.day, staff)} is closed. Thank you: the owner has the day's report. Your sales: ${total(theirs)} ${sales(staff, theirs.length)}.`,
        `${label(payload.day, staff)} imefungwa. Asante: mwenye duka amepata ripoti ya siku. Mauzo yako: ${total(theirs)} ${sales(staff, theirs.length)}.`) };
    }
  }
  return notSaved(tr(staff, "that isn't something the shop book does.", "hilo halifanywi na daftari la duka."));
}

// ── Reading it back ───────────────────────────────────────────────────

/** Today on WhatsApp: the whole picture for managers; their own sales for an attendant. */
export async function todayText(business: Business, staff: ShopStaff): Promise<string> {
  const today = localDay(business.timeZone);
  await freshen(business);
  const view = await getDay(business.id, today);
  const toCollect = view.sales.filter((sale) => sale.channel === "online" && sale.payment === "on_delivery" && !sale.voided);
  if (!isManager(staff)) {
    const mine = view.sales.filter((sale) => sale.soldBy === staff.userId && !sale.voided);
    const sum = (payment: string) => mine.filter((sale) => sale.payment === payment).reduce((total, sale) => total + sale.totalMinor, 0);
    const counted = Object.keys(view.counts.opening).length > 0;
    return [
      tr(staff, `Your sales today: ${ksh(mine.reduce((total, sale) => total + sale.totalMinor, 0))} ${sales(staff, mine.length)}.`, `Mauzo yako ya leo: ${ksh(mine.reduce((total, sale) => total + sale.totalMinor, 0))} ${sales(staff, mine.length)}.`),
      mine.length ? `${tr(staff, "Cash", "Taslimu")} ${ksh(sum("cash"))} · M-Pesa ${ksh(sum("mpesa"))}${sum("credit") ? ` · ${tr(staff, "credit", "deni")} ${ksh(sum("credit"))}` : ""}.` : "",
      counted ? tr(staff, "Morning count: done.", "Hesabu ya asubuhi: imefanyika.") : tr(staff, "Morning count: not yet. Send MORNING and I'll ask you item by item.", "Hesabu ya asubuhi: bado. Tuma ASUBUHI nikuulize bidhaa moja moja."),
      toCollect.length ? tr(staff,
        `Online orders to be paid on delivery: ${toCollect.map((sale) => `${sale.orderReference} ${ksh(sale.totalMinor)}`).join(", ")}. At the close, I'll ask how each was paid.`,
        `Oda za mtandaoni za kulipwa wakati wa kupeleka: ${toCollect.map((sale) => `${sale.orderReference} ${ksh(sale.totalMinor)}`).join(", ")}. Wakati wa kufunga, nitakuuliza kila moja ililipwa vipi.`) : "",
      view.closed ? tr(staff, "Today is closed.", "Leo imefungwa.") : "",
    ].filter(Boolean).join("\n");
  }
  return dayText(staff, view, true);
}

function dayText(staff: ShopStaff, view: DayView, live: boolean): string {
  const r = view.reckoning;
  const lines = [
    tr(staff, `${live ? "Today so far" : label(view.day, staff)}: sales ${ksh(r.sales.totalMinor)} ${sales(staff, r.sales.count)}.`, `${live ? "Leo hadi sasa" : label(view.day, staff)}: mauzo ${ksh(r.sales.totalMinor)} ${sales(staff, r.sales.count)}.`),
    `${tr(staff, "Cash", "Taslimu")} ${ksh(r.sales.byPayment.cash)} · M-Pesa ${ksh(r.sales.byPayment.mpesa)}${r.sales.byPayment.credit ? ` · ${tr(staff, "credit", "deni")} ${ksh(r.sales.byPayment.credit)}` : ""}.`,
    onlineLine(r, staff.lang === "sw" ? "sw" : "en"),
  ].filter(Boolean);
  if (view.closed) {
    lines.push(closingSummary(view).summary);
  } else {
    lines.push(tr(staff,
      `The drawer should hold ${ksh(r.cash.expectedMinor)} (float ${ksh(r.cash.floatMinor)}${r.cash.expensesMinor ? `, less ${ksh(r.cash.expensesMinor)} paid out` : ""}).`,
      `Droo inapaswa kuwa na ${ksh(r.cash.expectedMinor)} (float ${ksh(r.cash.floatMinor)}${r.cash.expensesMinor ? `, toa ${ksh(r.cash.expensesMinor)} zilizotoka` : ""}).`));
    const stock = r.items.filter((item) => item.expected !== null).map((item) => `${item.name} ${amount(item.expected!)} ${item.unit}${item.low ? tr(staff, " (low)", " (chache)") : ""}`);
    if (stock.length) lines.push(`${tr(staff, "Should be left", "Inapaswa kubaki")}: ${stock.join(", ")}.`);
    const overnight = r.items.filter((item) => (item.overnight ?? 0) > 0);
    if (overnight.length) lines.push(tr(staff,
      `Gone overnight, before the morning count: ${overnight.map((item) => `${item.name} ${amount(item.overnight!)} ${item.unit}${item.overnightMinor ? ` (${ksh(item.overnightMinor)})` : ""}`).join(", ")}.`,
      `Imepotea usiku, kabla ya hesabu ya asubuhi: ${overnight.map((item) => `${item.name} ${amount(item.overnight!)} ${item.unit}${item.overnightMinor ? ` (${ksh(item.overnightMinor)})` : ""}`).join(", ")}.`));
    const notCounted = r.items.filter((item) => item.opening === null).map((item) => item.name);
    if (notCounted.length && r.items.length) lines.push(`${tr(staff, "No morning count for", "Hakuna hesabu ya asubuhi ya")} ${notCounted.join(", ")}.`);
  }
  if (r.sales.voided.count) lines.push(`${r.sales.voided.count} ${tr(staff, "cancelled", "yamefutwa")} (${ksh(r.sales.voided.totalMinor)}).`);
  return lines.join("\n");
}

/** Online orders not yet confirmed: they come into the book once they are. */
export async function onlineText(business: Business, staff: ShopStaff): Promise<string> {
  const waiting = await onlineWaiting(business.id);
  if (!waiting.count) return "";
  return tr(staff,
    `Online orders waiting to be accepted or paid: ${waiting.count}, ${ksh(waiting.totalMinor)}. Each comes into the book once it's confirmed.`,
    `Oda za mtandaoni zinazosubiri kukubaliwa au kulipwa: ${waiting.count}, ${ksh(waiting.totalMinor)}. Kila moja inaingia kwenye daftari ikishathibitishwa.`);
}

/** The week, the last 7 days or the month: sales, profit, and what's to explain (managers). */
export async function periodText(business: Business, staff: ShopStaff, period: string): Promise<string> {
  if (!isManager(staff)) return tr(staff, "Profit and the week's figures are for managers and the owner.", "Faida na hesabu za wiki ni za meneja na mwenye duka.");
  const today = localDay(business.timeZone);
  const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const from = period === "this_month" ? `${today.slice(0, 8)}01` : period === "this_week" ? addDays(today, -weekday) : addDays(today, -6);
  const name = period === "this_month" ? tr(staff, "This month", "Mwezi huu") : period === "this_week" ? tr(staff, "This week", "Wiki hii") : tr(staff, "The last 7 days", "Siku 7 zilizopita");
  const data = await getPeriod(business.id, from, today);
  if (!data.days) return tr(staff, `${name}: nothing recorded in the shop book yet.`, `${name}: hakuna kilichorekodiwa kwenye daftari bado.`);
  const top = data.items.filter((item) => item.grossMinor !== null && item.out > 0).sort((a, b) => (b.grossMinor ?? 0) - (a.grossMinor ?? 0)).slice(0, 4);
  const loss = data.netMinor < 0;
  return [
    tr(staff, `${name} (${data.days} day${data.days === 1 ? "" : "s"}, ${data.closedDays} closed): sales ${ksh(data.salesMinor)}.`, `${name} (siku ${data.days}, ${data.closedDays} zimefungwa): mauzo ${ksh(data.salesMinor)}.`),
    tr(staff,
      `${loss ? "Loss" : "Profit"} ${ksh(Math.abs(data.netMinor))}: sales less stock ${ksh(data.costMinor)}, expenses ${ksh(data.expensesMinor)}${data.wasteMinor ? `, waste ${ksh(data.wasteMinor)}` : ""}.`,
      `${loss ? "Hasara" : "Faida"} ${ksh(Math.abs(data.netMinor))}: mauzo toa stoki ${ksh(data.costMinor)}, matumizi ${ksh(data.expensesMinor)}${data.wasteMinor ? `, uharibifu ${ksh(data.wasteMinor)}` : ""}.`),
    top.length ? `${tr(staff, "Best", "Bora")}: ${top.map((item) => `${item.name} ${ksh(item.grossMinor ?? 0)}${item.perUnitMinor ? ` (${ksh(item.perUnitMinor)}/${item.unit})` : ""}`).join(", ")}.` : "",
    data.cashShortMinor || data.unrecordedMinor || data.overnightMinor
      ? tr(staff,
        `To explain: cash short ${ksh(data.cashShortMinor)}, stock gone without a sale ${ksh(data.unrecordedMinor)}${data.overnightMinor ? `, gone overnight ${ksh(data.overnightMinor)}` : ""}.`,
        `Ya kuelezea: upungufu wa pesa ${ksh(data.cashShortMinor)}, stoki iliyotoka bila mauzo ${ksh(data.unrecordedMinor)}${data.overnightMinor ? `, iliyopotea usiku ${ksh(data.overnightMinor)}` : ""}.`)
      : data.closedDays ? tr(staff, "Cash and stock matched on the closed days.", "Pesa na stoki zililingana siku zilizofungwa.") : "",
    data.missingCost.length ? tr(staff, `Profit leaves out ${data.missingCost.join(", ")}: their cost isn't set.`, `Faida haijumuishi ${data.missingCost.join(", ")}: gharama yake haijawekwa.`) : "",
  ].filter(Boolean).join("\n");
}

// ── The menu, and what its rows say ───────────────────────────────────

type Row = { id: string; title: string; description: string };
const ROWS: Array<{ id: string; en: [string, string]; sw: [string, string]; manager?: boolean }> = [
  { id: "shop-today", en: ["Today's sales", "Sales, cash and stock so far"], sw: ["Mauzo ya leo", "Mauzo, pesa na stoki hadi sasa"] },
  { id: "shop-sale", en: ["Record a sale", "How to send a sale"], sw: ["Rekodi mauzo", "Jinsi ya kutuma mauzo"] },
  { id: "shop-morning", en: ["Morning count", "Before the first sale"], sw: ["Hesabu ya asubuhi", "Kabla ya mauzo ya kwanza"] },
  { id: "shop-stock", en: ["Stock in or waste", "Deliveries, spoilt, trimmed off"], sw: ["Mzigo au uharibifu", "Mzigo mpya, iliyoharibika"] },
  { id: "shop-money", en: ["Money out", "Transport, charcoal, wages"], sw: ["Pesa iliyotoka", "Usafiri, makaa, mishahara"] },
  { id: "shop-close", en: ["Close the day", "What's left and the cash"], sw: ["Funga siku", "Kilichobaki na pesa"] },
  { id: "shop-cancel", en: ["Cancel a sale", "Your last sale, with why"], sw: ["Futa mauzo", "Mauzo yako ya mwisho, na sababu"] },
  { id: "shop-week", en: ["This week", "Sales, profit and shortages"], sw: ["Wiki hii", "Mauzo, faida na upungufu"], manager: true },
  { id: "shop-add", en: ["Add an item", "Something new to sell"], sw: ["Ongeza bidhaa", "Kitu kipya cha kuuza"], manager: true },
];

export function menuRows(staff: ShopStaff): Row[] {
  const rows = ROWS.filter((row) => !row.manager || isManager(staff)).map((row) => {
    const [title, description] = staff.lang === "sw" ? row.sw : row.en;
    return { id: row.id, title, description: row.id === "shop-today" && !isManager(staff) ? tr(staff, "Your sales so far", "Mauzo yako hadi sasa") : description };
  });
  rows.push(staff.lang === "sw" ? { id: "shop-lang-en", title: "English", description: "Replies in English" } : { id: "shop-lang-sw", title: "Kiswahili", description: "Majibu kwa Kiswahili" });
  return rows;
}

const MENU_WORDS = /^\s*(menu|menyu|shop|duka|shop book|daftari|help|msaada|start|anza|hi|hello|habari|mambo|niaje|sasa)\s*[.!?]?\s*$/i;
const TODAY_WORDS = /^(today|today'?s sales|sales today|sales|leo|mauzo|mauzo ya leo|mauzo leo)$/;
const WEEK_WORDS = /^(week|this week|wiki|wiki hii|profit|faida)$/;
// Words only someone writing in Kiswahili sends: the replies switch to Kiswahili until they choose English.
const KIND_SW: Record<string, string> = { retail: "rejareja", wholesale: "jumla", cooked: "iliyopikwa", service: "huduma" };

// Words of a Swahili sentence, not the names of what's sold ("kuku 2 cash" is said in English too).
const SWAHILI_MARKERS = /\b(asubuhi|funga|jioni|nusu|robo|leo|mauzo|menyu|duka|habari|nimeuza|nimelipa|deni|taslimu|hakuna|imeisha|matumizi|imeharibika|tumepokea|daftari|msaada|mzigo|imebaki|kilichobaki|nimeongeza|tumeongeza|imefika|stoki)\b/;

/** A row's title (as a tap sends it, in either language) or one of its words: its id. */
function keywordRow(text: string, staff: ShopStaff): string | null {
  const plain = normalize(text);
  const row = ROWS.find((entry) => entry.en[0].toLowerCase() === plain || entry.sw[0].toLowerCase() === plain);
  if (row && (!row.manager || isManager(staff))) return row.id;
  if (TODAY_WORDS.test(plain)) return "shop-today";
  if (WEEK_WORDS.test(plain) && isManager(staff)) return "shop-week";
  if (/^(kiswahili|swahili)$/.test(plain)) return "shop-lang-sw";
  if (/^(english|kiingereza)$/.test(plain)) return "shop-lang-en";
  return null;
}

export type ShopReply =
  | { kind: "menu"; body: string; button: string; rows: Row[] }
  | { kind: "text"; text: string }
  | { kind: "prepared"; prepared: Prepared }
  | GuideStep;

/** What the shop book answers without the model: the menu, its rows, the questions, and the counter's short messages. */
export async function shopReply(business: Business, staff: ShopStaff, text: string, catalog: Catalog): Promise<ShopReply | null> {
  if (!staff.lang && SWAHILI_MARKERS.test(normalize(text))) {
    staff.lang = "sw";
    await setLanguage(business.id, staff.userId, "sw");
  }
  if (MENU_WORDS.test(text)) {
    return {
      kind: "menu", button: tr(staff, "Open menu", "Fungua menyu"), rows: menuRows(staff),
      body: tr(staff,
        `${business.name}: the shop book. Choose below, or just send a sale like "${example(catalog)}". You can also ask me anything about the business.`,
        `${business.name}: daftari la duka. Chagua hapa chini, au tuma mauzo moja kwa moja kama "${example(catalog)}". Unaweza pia kuniuliza chochote kuhusu biashara.`),
    };
  }
  const row = keywordRow(text, staff);
  if (row === "shop-lang-sw" || row === "shop-lang-en") {
    staff.lang = row === "shop-lang-sw" ? "sw" : "en";
    await setLanguage(business.id, staff.userId, staff.lang);
    return { kind: "text", text: tr(staff, "Done: I'll reply in English. Send MENU to start.", "Sawa: nitajibu kwa Kiswahili. Tuma MENYU kuanza.") };
  }
  if (row === "shop-morning" || row === "shop-close") {
    return startGuide(business, staff, { kind: "guide", flow: row === "shop-morning" ? "opening" : "close", counts: [], cashMinor: null, tillMinor: null }, catalog);
  }
  if (row) return { kind: "text", text: await rowText(business, staff, row, catalog) };
  // "Cash" or "M-Pesa" on its own reaches here only when no sale is waiting for it (a late or second tap).
  if (readPayment(text) && !/\d/.test(text)) {
    return { kind: "text", text: tr(staff,
      `There's no sale waiting for a payment, so nothing was saved. Send the sale again, like "${example(catalog).replace(/ (cash|mpesa)$/, "")} cash".`,
      `Hakuna mauzo yanayosubiri malipo, kwa hivyo hakuna kilichohifadhiwa. Tuma mauzo tena, kama "${example(catalog).replace(/ (cash|mpesa)$/, "")} cash".`) };
  }
  const parsed = readShopMessage(text, catalog);
  if (!parsed) return null;
  if (parsed.kind === "stock") return { kind: "text", text: await stockText(business, staff, catalog) };
  if (parsed.kind === "shelf") return { kind: "text", text: await shelfText(business, staff, parsed.counts, catalog) };
  // "stock" or "count" once the morning count is in: never a second morning count by mistake.
  if (parsed.kind === "guide" && parsed.loose && (await countedToday(business, null))) return { kind: "text", text: await stockText(business, staff, catalog) };
  if (parsed.kind === "counts" && parsed.loose && (await countedToday(business, parsed.counts))) return whatQuestion(business, staff, parsed.counts, catalog, "");
  if (parsed.kind === "guide") return startGuide(business, staff, parsed, catalog);
  if (parsed.kind === "sale" && parsed.payment === null) return askPayment(business, staff, parsed, catalog);
  return { kind: "prepared", prepared: await prepareShop(business, staff, parsed, catalog) };
}

export const shopExample = (catalog: Catalog) => example(catalog);

function example(catalog: Catalog): string {
  const option = catalog.options.find((entry) => entry.active && entry.stockItemId && !entry.priceOpen);
  return option ? `${option.name.toLowerCase()} 2 cash` : "sold 1200 cash";
}

// The menu's how-to replies show messages to copy: said so, so nobody takes them for entries.
const EXAMPLES_EN = "These are examples to copy: nothing is saved until you send one and tap YES.";
const EXAMPLES_SW = "Hii ni mifano ya kunakili: hakuna kinachohifadhiwa hadi utume mmoja na ubonyeze NDIO.";

async function rowText(business: Business, staff: ShopStaff, id: string, catalog: Catalog): Promise<string> {
  const first = catalog.items.find((item) => item.active)?.name.toLowerCase() ?? "beef";
  const second = catalog.items.filter((item) => item.active)[1]?.name.toLowerCase() ?? "";
  switch (id) {
    case "shop-today": {
      const online = isManager(staff) ? await onlineText(business, staff) : "";
      return [await todayText(business, staff), online].filter(Boolean).join("\n");
    }
    case "shop-week": return periodText(business, staff, "this_week");
    case "shop-sale": {
      const ways = catalog.options.filter((option) => option.active).slice(0, 8).map((option) => `${option.name} ${option.priceOpen ? tr(staff, "(price agreed)", "(bei ya maelewano)") : `${ksh(option.priceMinor)}/${option.unit}`}`);
      return tr(staff, [
        `Send each sale as it happens. ${EXAMPLES_EN}`,
        `• "${example(catalog)}"`,
        `• "${first} ya 500 mpesa SLK4H7XQ2P" (by the money, with the M-Pesa code)`,
        `• "ksh 100 ${first}" (by the money: Zaina works out the ${catalog.options.find((option) => option.active && option.stockItemId)?.unit ?? "kg"}, then tap Cash or M-Pesa)`,
        `• "${first} 3 credit Hotel Baraka" (who owes it)`,
        `• "sold 1200 cash" (just the money)`,
        ways.length ? `On sale: ${ways.join(", ")}.` : "",
      ].filter(Boolean).join("\n"), [
        `Tuma kila mauzo yanapotokea. ${EXAMPLES_SW}`,
        `• "${example(catalog)}"`,
        `• "${first} ya 500 mpesa SLK4H7XQ2P" (kwa pesa, na code ya M-Pesa)`,
        `• "ksh 100 ${first}" (kwa pesa: Zaina anahesabu ${catalog.options.find((option) => option.active && option.stockItemId)?.unit ?? "kg"}, kisha bonyeza Taslimu au M-Pesa)`,
        `• "${first} 3 deni Hotel Baraka" (nani anadaiwa)`,
        `• "nimeuza 1200 cash" (pesa tu)`,
        ways.length ? `Vinavyouzwa: ${ways.join(", ")}.` : "",
      ].filter(Boolean).join("\n"));
    }
    case "shop-stock": return tr(staff, [
      `How to record stock. ${EXAMPLES_EN}`,
      `• Stock that came in: "received ${first} 30"`,
      `• With what it cost: "received ${first} 30 for 16500 cash" (or mpesa, owner, credit)`,
      second ? `• Several at once: "received ${first} 30 ${second} 10"` : "",
      `• Spoilt or trimmed off: "waste ${first} 1.5"`,
      isManager(staff) ? `• What should be on the shelf now: "stock"` : "",
      isManager(staff) ? `• Check the shelf against the book: "${first} 12 left"` : "",
    ].filter(Boolean).join("\n"), [
      `Jinsi ya kurekodi stoki. ${EXAMPLES_SW}`,
      `• Mzigo ulioingia: "tumepokea ${first} 30"`,
      `• Na gharama yake: "tumepokea ${first} 30 kwa 16500 cash" (au mpesa, owner, deni)`,
      second ? `• Vingi pamoja: "mzigo ${first} 30 ${second} 10"` : "",
      `• Iliyoharibika: "imeharibika ${first} 1.5"`,
      isManager(staff) ? `• Kinachopaswa kuwa kwenye rafu: "stoki"` : "",
      isManager(staff) ? `• Kukagua rafu na daftari: "${first} imebaki 12"` : "",
    ].filter(Boolean).join("\n"));
    case "shop-money": return tr(staff,
      `How to record money paid out. ${EXAMPLES_EN}\n• "paid transport 300" (taken from the drawer)\n• "paid rent 15000 owner" (paid by the owner; or mpesa)`,
      `Jinsi ya kurekodi pesa iliyotoka. ${EXAMPLES_SW}\n• "nimelipa transport 300" (inatoka kwenye droo)\n• "nimelipa rent 15000 owner" (imelipwa na mwenye duka; au mpesa)`);
    case "shop-cancel": return tr(staff,
      "Send: cancel last, and why. Like: cancel last wrong cut\nThe owner is told.",
      "Tuma: futa ya mwisho, na sababu. Kama: futa ya mwisho nimekosea bei\nMwenye duka ataambiwa.");
    case "shop-add": return tr(staff,
      "Tell me the item, how you count it and its price, like: \"Add tomatoes, per kg, 120, costs me 80\".",
      "Niambie bidhaa, jinsi unavyoipima na bei yake, kama: \"Ongeza nyanya, kwa kg, 120, inanigharimu 80\".");
  }
  return "";
}

// ── For Zaina, when the words need reading ────────────────────────────

export const shopDeclarations: FunctionDeclaration[] = [
  { name: "shop_book", description: "The shop book (the counter's records): today's sales and stock, a period's sales and profit (managers), or the items and ways of selling with their ids.", parameters: { type: Type.OBJECT, properties: { what: { type: Type.STRING, enum: ["today", "this_week", "last_7_days", "this_month", "items"] } }, required: ["what"] } },
  { name: "prepare_shop_sale", description: "Prepare a sale for the shop book. Each line: option_id (from shop_book items) with quantity or amount (the money asked for), unit_price only for a price agreed at the counter; or, for something not in the book, name and amount. Saved only when they tap YES.", parameters: { type: Type.OBJECT, properties: {
    lines: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { option_id: { type: Type.STRING }, name: { type: Type.STRING }, quantity: { type: Type.NUMBER }, amount: { type: Type.NUMBER, description: "Shillings" }, unit_price: { type: Type.NUMBER, description: "Shillings per unit" } } } },
    payment: { type: Type.STRING, enum: ["cash", "mpesa", "credit"], description: "How it was paid; with paid_now, how the part paid now was paid (cash or mpesa)" }, mpesa_code: { type: Type.STRING }, customer: { type: Type.STRING, description: "Who owes it, for credit, or who owes the rest with paid_now" },
    paid_now: { type: Type.NUMBER, description: "Shillings, only when part is paid now and the rest is owed (\"4000 paid, the rest by Jose\"): one line only" },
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
  "Online orders come into the book by themselves once confirmed: never record one again as a sale. An order paid on delivery is marked cash or M-Pesa at the close (or under Shop book → Sell in the dashboard).",
  "Each morning count is checked against last night's (or what the book expected, if the day wasn't closed): anything less is \"gone overnight\", and the owner and managers are told at once. Never tell an attendant what last night's count was. The online menu's stock for an item linked in Set up follows the shelf, so Zaina stops offering it once it's gone.",
  "Stock that came in (a delivery, new stock, restock, added, mzigo) is prepare_shop_stock with kind received, one call per item: never a count and never a sale. prepare_shop_count is only the morning count, before the first sale, or a manager correcting it when they say so. Once it's done, never use it for a delivery or for what's on the shelf now.",
  "What's on the shelf now isn't saved: managers read it with shop_book today (\"Should be left\"), and tell them to send it like \"beef 12 left\" to check it against the book. What's left at the end of the day is the close.",
  "Never ask the morning count's or the close's questions yourself, and never ask for the cash in the drawer: call prepare_shop_count or prepare_shop_close with what they gave, and I ask for anything missing, one question at a time. Or tell them to send MORNING or CLOSE (ASUBUHI or FUNGA).",
  "Part paid now, the rest owed (\"15 kg wholesale, 4000 paid, the rest by Jose\"): prepare_shop_sale with paid_now, the payment for that part (ask cash or M-Pesa if they didn't say) and customer for who owes the rest. Never put the whole sale on credit when some was paid.",
].join("\n");

const minor = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : null);

/** Runs a shop tool for Zaina: a read, or an entry prepared for YES (made). */
export async function runShopTool(business: Business, staff: ShopStaff, name: string, args: any, catalog: Catalog): Promise<{ result: unknown; prepared?: Extract<Prepared, { ok: true }>; guide?: GuideStep }> {
  if (name === "shop_book") {
    const what = String(args?.what ?? "today");
    if (what === "items") {
      return { result: { ok: true, items: catalog.items.filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, unit: item.unit })), ways_to_sell: catalog.options.filter((option) => option.active).map((option) => ({ option_id: option.id, name: option.name, kind: option.kind, unit: option.unit, price: option.priceOpen ? "agreed at the counter" : ksh(option.priceMinor), item_id: option.stockItemId })) } };
    }
    if (what === "today") return { result: { ok: true, text: [await todayText(business, staff), isManager(staff) ? await onlineText(business, staff) : ""].filter(Boolean).join("\n") } };
    return { result: { ok: true, text: await periodText(business, staff, what) } };
  }
  let parsed: Exclude<Parsed, { kind: "guide" }> | null = null;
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
      const paidNow = minor(args?.paid_now);
      parsed = { kind: "sale", lines, payment, mpesaCode: code, customer: typeof args?.customer === "string" && args.customer.trim() ? args.customer.trim().slice(0, 80) : null, ...(paidNow ? { paidMinor: paidNow } : {}) };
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
      // Anything missing (an item, the cash): I ask it, one question at a time, never the model.
      const step = await startGuide(business, staff, { kind: "guide", flow: "close", counts: list, cashMinor: minor(args?.cash), tillMinor: minor(args?.mpesa) }, catalog);
      if (step.kind === "ask") return { result: { ok: true, asked: "I'm asking them for the rest of the close, one question at a time: say nothing more." }, guide: step };
      if (!step.prepared.ok) return { result: step.prepared };
      return { result: { ok: true }, prepared: step.prepared };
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
      const prepared = await prepareItem(staff, args, catalog);
      return prepared.ok ? { result: { ok: true }, prepared } : { result: prepared };
    }
    default:
      return { result: { ok: false, error: "unknown_tool" } };
  }
  const prepared = await prepareShop(business, staff, parsed, catalog);
  return prepared.ok ? { result: { ok: true }, prepared } : { result: prepared };
}
