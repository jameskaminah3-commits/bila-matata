// src/shop/words.ts
//
// The counter's short messages, read without the model: instant, free, and
// exact. A message in one of these shapes becomes an entry to confirm with
// YES; anything else, or anything this can't place for certain, goes to
// Zaina (src/owner/assistant.ts), who reads messier words and Swahili.
//
//   beef 2 cash                          a sale (kg, pieces, plates: the way it's sold)
//   beef 1/2, goat 1 mpesa SLK4H7XQ2P    several at once, with the M-Pesa code
//   beef ya 500 cash · beef 500/= cash   by the money asked for
//   beef wholesale 30 @660 credit Hotel Baraka
//   sold 1200 cash · sold sukuma 60 cash a quick sale: the money, no stock
//   morning beef 42 goat 18              the morning count (asubuhi)
//   close beef 12 goat 6 cash 17700 mpesa 22600   the evening close (funga)
//   received beef 30 for 16500 cash      a delivery, and what it cost
//   waste beef 1.5                       spoilt or trimmed off
//   paid transport 300                   money out (from the drawer unless "mpesa" or "owner")
//   cancel last sale wrong cut           the last sale this person made, with why

import type { Catalog } from "./store.ts";

export type Payment = "cash" | "mpesa" | "credit";
export type ParsedLine = { optionId?: string; name?: string; quantity?: number; amountMinor?: number; unitPriceMinor?: number };
export type Parsed =
  | { kind: "sale"; lines: ParsedLine[]; payment: Payment; mpesaCode: string | null; customer: string | null }
  | { kind: "counts"; which: "opening"; counts: Array<{ itemId: string; quantity: number }> }
  | { kind: "close"; counts: Array<{ itemId: string; quantity: number }>; cashMinor: number | null; tillMinor: number | null }
  | { kind: "move"; move: "received" | "waste" | "own_use"; itemId: string; quantity: number; costMinor: number | null; paidFrom: "cash" | "mpesa" | "owner" | "credit" | null }
  | { kind: "expense"; category: string; amountMinor: number; paidFrom: "cash" | "mpesa" | "owner" }
  | { kind: "cancel_last"; reason: string };

const PAY: Array<[RegExp, Payment]> = [[/^(cash|kesh|taslimu|pesa)$/, "cash"], [/^(mpesa|m-pesa|till|lipa)$/, "mpesa"], [/^(credit|deni|mkopo)$/, "credit"]];
const payOf = (word: string): Payment | null => PAY.find(([pattern]) => pattern.test(word))?.[1] ?? null;
const SALE_START = /^(sold|sale|sell|uza|nimeuza|umeuza|imeuzwa)\b\s*/;
const OPENING_START = /^(morning|opening|open|asubuhi|morning count|opening count|stock)\b\s*:?\s*/;
const CLOSE_START = /^(close|closing|evening|jioni|funga|kufunga)\b\s*:?\s*/;
const RECEIVED_START = /^(received|delivery|delivered|imeingia|tumepokea|nimepokea|in)\b\s*:?\s*/;
const WASTE_START = /^(waste|wasted|spoilt|spoiled|imeharibika|imeoza)\b\s*:?\s*/;
const OWN_USE_START = /^(own use|staff meal|chakula)\b\s*:?\s*/;
const EXPENSE_START = /^(paid out|paid|spent|expense|expenses|nimelipa|matumizi)\b\s*:?\s*/;
const CANCEL_LAST = /^(cancel|undo|futa)\s+(the\s+)?last(\s+sale)?\b\s*[:,-]?\s*(.*)$/;
const UNITS = new Set(["kg", "kgs", "kilo", "kilos", "g", "pc", "pcs", "piece", "pieces", "plate", "plates", "sqft", "sq", "ft", "l", "litre", "litres", "bunch", "bunches", "sheet", "sheets", "crate", "crates", "bag", "bags", "job", "trip"]);
const AMOUNT_BEFORE = new Set(["ya", "for", "worth", "ksh", "kes", "sh", "shs", "bei"]);
const AMOUNT_AFTER = new Set(["bob", "shillings", "shilingi", "/=", "ksh", "kes"]);
const CODE = /^(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{10}$/;

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/\b1\/2\b|½/g, " 0.5 ")
    .replace(/\b1\/4\b|¼/g, " 0.25 ")
    .replace(/\b3\/4\b|¾/g, " 0.75 ")
    .replace(/(\d)\/=/g, "$1 /=")
    .replace(/@\s*/g, " @ ")
    .replace(/(\d)(kg|kgs|g|pcs|pc|l)\b/g, "$1 $2")
    .replace(/[;|]/g, ",")
    .replace(/\s*,\s*/g, " , ")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const isNumber = (word: string) => /^\d+(\.\d+)?$/.test(word);
const words = (text: string) => text.split(" ").filter((word) => word && word !== "," && word !== "and" && word !== "na" && word !== "+" && word !== "x" && word !== "×");
const clean = (name: string) => name.replace(/\s+/g, " ").trim();

/** "<name> <number> [unit]" pairs, with amounts marked ("ya 500", "500/="); null if a part doesn't fit. */
function pairs(text: string): Array<{ name: string; number: number; amount: boolean; unitPrice: number | null }> | null {
  const tokens = words(text);
  const found: Array<{ name: string; number: number; amount: boolean; unitPrice: number | null }> = [];
  let name: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const word = tokens[index];
    if (word === "@" || word === "at") {
      const price = tokens[index + 1];
      if (!found.length || !price || !isNumber(price)) return null;
      found[found.length - 1].unitPrice = Number(price);
      index += 1;
      continue;
    }
    if (isNumber(word)) {
      let amount = false;
      const before = name[name.length - 1];
      if (before && AMOUNT_BEFORE.has(before)) {
        amount = true;
        name = name.slice(0, -1);
      }
      const after = tokens[index + 1];
      if (after && AMOUNT_AFTER.has(after)) {
        amount = true;
        index += 1;
      } else if (after && UNITS.has(after)) {
        index += 1;
      }
      found.push({ name: clean(name.join(" ")), number: Number(word), amount, unitPrice: null });
      name = [];
      continue;
    }
    name.push(word);
  }
  if (name.length) return null;
  return found;
}

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
const plural = (value: string) => value.replace(/(es|s)$/, "");

/** The one way of selling these words name: exact, or the item's retail way, or the only one they fit. */
export function findOption(name: string, catalog: Catalog): Catalog["options"][number] | null {
  const wanted = norm(name);
  if (!wanted) return null;
  const options = catalog.options.filter((option) => option.active);
  const exact = options.filter((option) => norm(option.name) === wanted || plural(norm(option.name)) === plural(wanted));
  if (exact.length === 1) return exact[0];
  const item = catalog.items.find((entry) => entry.active && (norm(entry.name) === wanted || plural(norm(entry.name)) === plural(wanted)));
  if (item) {
    const ways = options.filter((option) => option.stockItemId === item.id);
    const retail = ways.filter((option) => option.kind === "retail");
    if (retail.length === 1) return retail[0];
    if (ways.length === 1) return ways[0];
    return null;
  }
  const parts = wanted.split(" ");
  const fits = options.filter((option) => parts.every((part) => norm(option.name).split(" ").some((word) => word.startsWith(plural(part)))));
  return fits.length === 1 ? fits[0] : null;
}

export function findItem(name: string, catalog: Catalog): Catalog["items"][number] | null {
  const wanted = norm(name);
  if (!wanted) return null;
  const items = catalog.items.filter((item) => item.active);
  const exact = items.filter((item) => norm(item.name) === wanted || plural(norm(item.name)) === plural(wanted));
  if (exact.length === 1) return exact[0];
  const fits = items.filter((item) => norm(item.name).split(" ").some((word) => word.startsWith(plural(wanted))) || norm(item.name).startsWith(wanted));
  return fits.length === 1 ? fits[0] : null;
}

const minor = (value: number) => Math.round(value * 100);

function readSale(text: string, catalog: Catalog, quick: boolean): Parsed | null {
  const tokens = text.split(" ");
  // The payment word, and what follows it: an M-Pesa code, or who owes it.
  const at = tokens.findIndex((word) => payOf(word) !== null);
  if (at < 0) return null;
  const payment = payOf(tokens[at])!;
  const rest = tokens.slice(at + 1).filter((word) => word !== ",");
  const body = tokens.slice(0, at).join(" ").replace(/\s*,\s*$/, "");
  let mpesaCode: string | null = null;
  let customer: string | null = null;
  if (payment === "mpesa" && rest.length) {
    if (rest.length !== 1 || !CODE.test(rest[0])) return null;
    mpesaCode = rest[0].toUpperCase();
  } else if (payment === "credit") {
    customer = rest.join(" ").replace(/^(to|for|kwa)\s+/, "").trim() || null;
    if (!customer) return null;
    customer = customer.replace(/\b\w/g, (letter) => letter.toUpperCase());
  } else if (rest.length) {
    return null;
  }
  const found = pairs(body);
  if (!found || !found.length) return null;
  const lines: ParsedLine[] = [];
  for (const pair of found) {
    const option = pair.name ? findOption(pair.name, catalog) : null;
    if (option) {
      if (pair.unitPrice !== null && !option.priceOpen) return null;
      lines.push({ optionId: option.id, ...(pair.amount ? { amountMinor: minor(pair.number) } : { quantity: pair.number }), ...(pair.unitPrice !== null ? { unitPriceMinor: minor(pair.unitPrice) } : {}) });
      continue;
    }
    // Not in the book: a quick sale, only when it's plainly money ("sold 1200 cash", "sold sukuma 60 cash").
    const known = pair.name && (findItem(pair.name, catalog) || catalog.options.some((option) => norm(option.name).includes(norm(pair.name))));
    if (known || pair.unitPrice !== null) return null;
    if (!quick && !pair.amount) return null;
    lines.push({ name: pair.name ? pair.name.charAt(0).toUpperCase() + pair.name.slice(1) : "Sale", amountMinor: minor(pair.number) });
  }
  return { kind: "sale", lines, payment, mpesaCode, customer };
}

function readCounts(text: string, catalog: Catalog): Array<{ itemId: string; quantity: number }> | null {
  const found = pairs(text);
  if (!found || !found.length) return null;
  const counts = [];
  for (const pair of found) {
    const item = findItem(pair.name, catalog);
    if (!item || pair.amount) return null;
    counts.push({ itemId: item.id, quantity: pair.number });
  }
  return new Set(counts.map((count) => count.itemId)).size === counts.length ? counts : null;
}

/** What a message means for the shop book, or null to let Zaina read it. */
export function readShopMessage(raw: string, catalog: Catalog): Parsed | null {
  const text = normalize(raw);
  if (!text || text.length > 400) return null;

  const cancel = CANCEL_LAST.exec(text);
  if (cancel) {
    const reason = cancel[4].replace(/^(because|coz|kwa sababu)\s+/, "").trim();
    return reason.length >= 3 ? { kind: "cancel_last", reason: reason.charAt(0).toUpperCase() + reason.slice(1) } : null;
  }

  if (OPENING_START.test(text)) {
    const counts = readCounts(text.replace(OPENING_START, ""), catalog);
    return counts ? { kind: "counts", which: "opening", counts } : null;
  }

  if (CLOSE_START.test(text)) {
    let body = text.replace(CLOSE_START, "");
    let cashMinor: number | null = null;
    let tillMinor: number | null = null;
    body = body.replace(/\b(cash|kesh|taslimu)\s+(?:ksh\s+)?(\d+(?:\.\d+)?)\b/, (_match, _word, value) => { cashMinor = minor(Number(value)); return " "; });
    body = body.replace(/\b(mpesa|m-pesa|till)\s+(?:ksh\s+)?(\d+(?:\.\d+)?)\b/, (_match, _word, value) => { tillMinor = minor(Number(value)); return " "; });
    const trimmed = body.replace(/\s+/g, " ").trim();
    const counts = trimmed ? readCounts(trimmed, catalog) : [];
    if (counts === null) return null;
    return { kind: "close", counts, cashMinor, tillMinor };
  }

  for (const [start, move] of [[RECEIVED_START, "received"], [WASTE_START, "waste"], [OWN_USE_START, "own_use"]] as const) {
    if (!start.test(text)) continue;
    let body = text.replace(start, "");
    let costMinor: number | null = null;
    let paidFrom: "cash" | "mpesa" | "owner" | "credit" | null = null;
    if (move === "received") {
      body = body.replace(/\b(for|cost|costing|kwa|bei)\s+(?:ksh\s+)?(\d+(?:\.\d+)?)(\s*\/=)?/, (_match, _word, value) => { costMinor = minor(Number(value)); return " "; });
      body = body.replace(/\b(?:paid\s+)?(?:by\s+|from\s+|with\s+)?(cash|mpesa|m-pesa|owner|credit|deni)\s*$/, (_match, word) => { paidFrom = word === "deni" ? "credit" : word === "m-pesa" ? "mpesa" : word; return " "; });
    }
    const found = pairs(body.replace(/\s+/g, " ").trim());
    if (!found || found.length !== 1) return null;
    const item = findItem(found[0].name, catalog);
    if (!item || found[0].amount || found[0].number <= 0) return null;
    return { kind: "move", move, itemId: item.id, quantity: found[0].number, costMinor, paidFrom: costMinor ? paidFrom ?? "owner" : null };
  }

  if (EXPENSE_START.test(text)) {
    let body = text.replace(EXPENSE_START, "");
    let paidFrom: "cash" | "mpesa" | "owner" = "cash";
    body = body.replace(/\b(?:by\s+|from\s+|with\s+|via\s+)?(cash|mpesa|m-pesa|owner)\s*$/, (_match, word) => { paidFrom = word === "m-pesa" ? "mpesa" : word; return " "; });
    const found = pairs(body.replace(/\s+/g, " ").trim().replace(/\bfor\s+/, ""));
    if (!found || found.length !== 1 || !found[0].name || found[0].number <= 0) return null;
    const category = found[0].name.replace(/^(for|ya)\s+/, "");
    return { kind: "expense", category: category.charAt(0).toUpperCase() + category.slice(1), amountMinor: minor(found[0].number), paidFrom };
  }

  // A sale: "sold …", or just "<item> <amount> <payment>" for something in the book.
  const quick = SALE_START.test(text);
  return readSale(text.replace(SALE_START, ""), catalog, quick);
}
