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
//   close · funga · morning · asubuhi    alone: one question at a time (whatsapp.ts)
//
// Written as people write at a counter: "2kg beef cash", "beef nusu kilo",
// "kuku 2 m pesa", "beff 2 cash" (one letter off), "beef 2kg 1500 cash"
// (the total, checked). A bare number of 100 or more is money: "beef 500
// cash" is KSh 500 of beef, never 500 kg.

import type { Catalog } from "./store.ts";

export type Payment = "cash" | "mpesa" | "credit";
export type ParsedLine = { optionId?: string; name?: string; quantity?: number; amountMinor?: number; unitPriceMinor?: number };
export type Parsed =
  // payment null: the sale was sent without it ("cooked pork 100"), so it's asked with one tap.
  /** paidMinor: only part paid now (by payment, cash or M-Pesa); the rest is owed by customer. */
  | { kind: "sale"; lines: ParsedLine[]; payment: Payment | null; mpesaCode: string | null; customer: string | null; paidMinor?: number }
  /** loose: said with "stock" or "count", not "morning": once the morning count is in, it's asked what it is. */
  | { kind: "counts"; which: "opening"; counts: Array<{ itemId: string; quantity: number }>; loose?: true }
  | { kind: "close"; counts: Array<{ itemId: string; quantity: number }>; cashMinor: number | null; tillMinor: number | null }
  | { kind: "move"; move: "received" | "waste" | "own_use"; itemId: string; quantity: number; costMinor: number | null; paidFrom: "cash" | "mpesa" | "owner" | "credit" | null }
  /** Several items in one delivery ("mzigo beef 30 goat 10"), or waste of several. */
  | { kind: "moves"; move: "received" | "waste" | "own_use"; items: Array<{ itemId: string; quantity: number }>; costMinor: number | null; paidFrom: "cash" | "mpesa" | "owner" | "credit" | null }
  /** "pork 5 left": what's on the shelf now, checked against the book; nothing saved. */
  | { kind: "shelf"; counts: Array<{ itemId: string; quantity: number }> }
  /** "stock?", "how much pork is left": what the book says is on the shelf. */
  | { kind: "stock" }
  | { kind: "expense"; category: string; amountMinor: number; paidFrom: "cash" | "mpesa" | "owner" }
  | { kind: "cancel_last"; reason: string }
  | { kind: "guide"; flow: "opening" | "close"; counts: Array<{ itemId: string; quantity: number }>; cashMinor: number | null; tillMinor: number | null; loose?: true };

// "pesa" is money of any kind, so it isn't read as cash.
const PAY: Array<[RegExp, Payment]> = [[/^(cash|kash|kesh|taslimu)$/, "cash"], [/^(mpesa|till)$/, "mpesa"], [/^(credit|deni|mkopo)$/, "credit"]];
const payOf = (word: string): Payment | null => PAY.find(([pattern]) => pattern.test(word))?.[1] ?? null;
const SALE_START = /^(sold|sale|sell|uza|nimeuza|umeuza|imeuzwa)\b\s*/;
const OPENING_START = /^(hesabu ya asubuhi|stock ya asubuhi|stoki ya asubuhi|morning count|opening count|morning stock|opening stock|morning|opening|open|asubuhi)\b\s*:?\s*/;
// "stock pork 20": the morning count while there isn't one; after it, asked (a delivery, or what's on the shelf now).
const LOOSE_START = /^(stock|stoki|count|hesabu)\b\s*:?\s*/;
const COUNT_WORD = /^(count|stock|stoki|hesabu)\b\s*:?\s*/;
const CLOSE_START = /^(close|closing|evening|jioni|funga|kufunga|funga siku|close the day)\b\s*:?\s*/;
const RECEIVED_START = /^(stock in|new stock|mzigo mpya|mzigo umefika|mzigo umeingia|mzigo|received|receive|delivery|delivered|restock|restocked|added|add|bought|imeingia|imefika|umefika|tumepokea|nimepokea|tumeongeza|nimeongeza|ongeza|tumenunua|nimenunua|in)\b\s*:?\s*/;
// "pork received 10kg", "pork 10kg imefika", "beef 30 in": the delivery word after the item.
const RECEIVED_AFTER = /\s(received|delivered|imeingia|imefika|umefika|added)\b|\s(in)$/;
// "pork 5 left", "pork imebaki 5", "remaining: pork 5 beef 3".
const SHELF_WORD = /\b(left|remaining|remains|imebaki|zimebaki|iliyobaki|kilichobaki|zilizobaki)\b/;
const SHELF_WORDS = new RegExp(SHELF_WORD.source, "g");
const STOCK_QUESTION = /^(stock|stoki|count|hesabu|check stock|stock check|stock left|stock now|stock balance|stock iko aje|stock ikoje|stoki iko aje|stock ngapi|how much stock|how much is left|what'?s left|what is left|kilichobaki|imebaki ngapi|zimebaki ngapi)( (is left|now|today|leo|sasa|iko aje))?$|^how much \w+( \w+)? (is )?left( now)?$|^\w+( \w+)? (ngapi imebaki|imebaki ngapi|zimebaki ngapi)$/;
const WASTE_START = /^(waste|wasted|spoilt|spoiled|imeharibika|imeoza)\b\s*:?\s*/;
const OWN_USE_START = /^(own use|staff meal|chakula)\b\s*:?\s*/;
const EXPENSE_START = /^(paid out|paid|spent|expense|expenses|nimelipa|matumizi)\b\s*:?\s*/;
const CANCEL_LAST = /^(cancel|undo|futa)\s+(the\s+)?(last|ya mwisho)(\s+(sale|mauzo))?\b\s*[:,-]?\s*(.*)$/;
const UNITS = new Set(["kg", "kgs", "kilo", "kilos", "g", "pc", "pcs", "piece", "pieces", "plate", "plates", "sqft", "sq", "ft", "l", "litre", "litres", "liter", "liters", "lita", "bunch", "bunches", "sheet", "sheets", "crate", "crates", "bag", "bags", "job", "trip", "sahani", "kipande", "vipande", "pande", "mfuko", "mafungu", "fungu"]);
/** Units that are weighed or measured: a bare number of 100 or more on these is money. */
const MEASURED = /^(kg|g|l|litre|liter|ml|m|metre|meter|sqft|sq ft|ft)$/;
const AMOUNT_BEFORE = new Set(["ya", "for", "worth", "ksh", "kshs", "kes", "sh", "shs", "bei"]);
const AMOUNT_AFTER = new Set(["bob", "shillings", "shilingi", "/=", "ksh", "kshs", "kes"]);
/** Money said first: "ksh 100 cooked pork". */
const CURRENCY = new Set(["ksh", "kshs", "kes", "sh", "shs"]);
const CODE = /^(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{10}$/;

const SWAHILI_NUMBERS: Array<[RegExp, string]> = [
  [/\brobo tatu\b/g, "0.75"], [/\bnusu\b/g, "0.5"], [/\brobo\b/g, "0.25"],
  [/\bmoja\b/g, "1"], [/\bmbili\b/g, "2"], [/\btatu\b/g, "3"], [/\bnne\b/g, "4"], [/\btano\b/g, "5"],
  [/\bsita\b/g, "6"], [/\bsaba\b/g, "7"], [/\bnane\b/g, "8"], [/\btisa\b/g, "9"], [/\bkumi\b/g, "10"],
];

export function normalize(text: string): string {
  let out = text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    // Copied from an example with its quotes: "received pork 30".
    .replace(/["\u201c\u201d]/g, " ")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/\blipa na m-?\s?pesa\b/g, "mpesa")
    .replace(/\bm[-\s]pesa\b/g, "mpesa")
    .replace(/(^|[^\d.])1\/2(?![\d/])|½/g, "$1 0.5 ")
    .replace(/(^|[^\d.])1\/4(?![\d/])|¼/g, "$1 0.25 ")
    .replace(/(^|[^\d.])3\/4(?![\d/])|¾/g, "$1 0.75 ");
  for (const [pattern, value] of SWAHILI_NUMBERS) out = out.replace(pattern, value);
  return out
    .replace(/(\d)\/=/g, "$1 /=")
    .replace(/@\s*/g, " @ ")
    .replace(/(\d)(kg|kgs|g|pcs|pc|l|kshs|ksh|bob)\b/g, "$1 $2")
    .replace(/\b(kshs|ksh|kes|shs|sh)\.?(\d)/g, "$1 $2")
    .replace(/[;|]/g, ",")
    .replace(/\s*,\s*/g, " , ")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const isNumber = (word: string) => /^\d+(\.\d+)?$/.test(word);
const words = (text: string) => text.split(" ").filter((word) => word && word !== "," && word !== "and" && word !== "na" && word !== "+" && word !== "x" && word !== "×");
const clean = (name: string) => name.replace(/\s+/g, " ").trim();

type Pair = { name: string; number: number; amount: boolean; unit: string | null; unitPrice: number | null; parts?: number[] };

/** "<name> <number> [unit]" pairs, or "<number> [unit] <name>"; amounts marked ("ya 500", "500/="); null if a part doesn't fit. */
function pairs(text: string): Pair[] | null {
  const tokens = words(text);
  if (tokens.length && isNumber(tokens[0])) return numberFirst(tokens);
  if (tokens.length > 1 && CURRENCY.has(tokens[0]) && isNumber(tokens[1])) {
    const found = numberFirst(tokens.slice(1));
    if (found?.length) found[0].amount = true;
    return found;
  }
  const found: Pair[] = [];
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
      let unit: string | null = null;
      // "beef kilo 1", "beef ya 500"
      const before = name[name.length - 1];
      if (before && AMOUNT_BEFORE.has(before)) {
        amount = true;
        name = name.slice(0, -1);
      } else if (before && UNITS.has(before) && name.length > 1) {
        unit = before;
        name = name.slice(0, -1);
      }
      const after = tokens[index + 1];
      if (after && AMOUNT_AFTER.has(after)) {
        amount = true;
        index += 1;
      } else if (after && UNITS.has(after)) {
        unit = after;
        index += 1;
      }
      found.push({ name: clean(name.join(" ")), number: Number(word), amount, unit, unitPrice: null });
      name = [];
      continue;
    }
    name.push(word);
  }
  if (name.length) return null;
  return found;
}

/** "2 kg beef, 1 goat": the number, its unit, then the name. */
function numberFirst(tokens: string[]): Pair[] | null {
  const found: Pair[] = [];
  let index = 0;
  while (index < tokens.length) {
    if (!isNumber(tokens[index])) return null;
    const number = Number(tokens[index]);
    index += 1;
    let unit: string | null = null;
    let amount = false;
    if (tokens[index] && UNITS.has(tokens[index])) unit = tokens[index++];
    else if (tokens[index] && AMOUNT_AFTER.has(tokens[index])) { amount = true; index += 1; }
    if (tokens[index] === "of" || tokens[index] === "ya") index += 1;
    const name: string[] = [];
    while (index < tokens.length && !isNumber(tokens[index])) name.push(tokens[index++]);
    // Just the money ("sold 1200 cash"): the only number, with no name.
    if (!name.length && (found.length || index < tokens.length)) return null;
    found.push({ name: clean(name.join(" ")), number, amount, unit, unitPrice: null });
  }
  return found;
}

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
const plural = (value: string) => value.replace(/(es|s)$/, "");

// Swahili names for what most shops sell, tried when the owner named things in English.
const SWAHILI: Record<string, string> = {
  kuku: "chicken", mbuzi: "goat", ngombe: "beef", "ng'ombe": "beef", kondoo: "mutton", nguruwe: "pork", samaki: "fish",
  mayai: "eggs", yai: "egg", maziwa: "milk", mchele: "rice", unga: "flour", sukari: "sugar", maharagwe: "beans",
  viazi: "potatoes", nyanya: "tomatoes", vitunguu: "onions", kitunguu: "onion", mafuta: "oil", maji: "water", mkate: "bread",
  matumbo: "tripe", maini: "liver", figo: "kidney", chumvi: "salt", majani: "tea leaves", kabichi: "cabbage", ndizi: "bananas",
};
function inEnglish(name: string): string | null {
  const parts = name.replace(/\bnyama ya\b/g, "").trim().split(" ").filter(Boolean);
  const translated = parts.map((part) => SWAHILI[part] ?? part).join(" ");
  return translated !== name ? translated : null;
}

/** One letter off (a typo, a swap, a letter missing or extra), for words of 4 letters or more. */
function oneOff(a: string, b: string): boolean {
  if (a === b || Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff = [...a].map((letter, index) => (letter === b[index] ? -1 : index)).filter((index) => index >= 0);
    return diff.length === 1 || (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]);
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  for (let index = 0; index < long.length; index += 1) if (long.slice(0, index) + long.slice(index + 1) === short) return true;
  return false;
}
const sameWords = (a: string, b: string, loose: boolean) => {
  const left = a.split(" ");
  const right = b.split(" ");
  return left.length === right.length && left.every((word, index) => plural(word) === plural(right[index]) || (loose && oneOff(plural(word), plural(right[index]))));
};

/** Tries the words as written, then in English, then one letter off: the one match, or null. */
function matchOne<T>(name: string, find: (wanted: string, loose: boolean) => T | null): T | null {
  const wanted = norm(name);
  if (!wanted) return null;
  const english = inEnglish(wanted);
  return find(wanted, false) ?? (english ? find(english, false) : null) ?? find(wanted, true) ?? (english ? find(english, true) : null);
}

// The kind of sale, said with the name: "pork wholesale 10", "cooked chicken 2", "kuku choma 1".
const KIND_WORDS: Record<string, string> = {
  retail: "retail", rejareja: "retail", wholesale: "wholesale", jumla: "wholesale", bulk: "wholesale",
  cooked: "cooked", fry: "cooked", fried: "cooked", choma: "cooked", roast: "cooked", roasted: "cooked", pika: "cooked", kupika: "cooked", imepikwa: "cooked", iliyopikwa: "cooked",
};

/**
 * The one way of selling these words name: exact, or the item's retail way, or the only one they fit.
 * Ways that share a name (Pork retail, Pork wholesale, Pork cooked, all "Pork") are told apart by a
 * kind word with it; without one, the retail way.
 */
export function findOption(name: string, catalog: Catalog): Catalog["options"][number] | null {
  const options = catalog.options.filter((option) => option.active);
  const pick = (wanted: string, loose: boolean, kind: string | null) => {
    const ofKind = (option: Catalog["options"][number]) => !kind || option.kind === kind;
    const exact = options.filter((option) => sameWords(norm(option.name), wanted, loose) && ofKind(option));
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) {
      const retail = exact.filter((option) => option.kind === "retail");
      return !kind && retail.length === 1 ? retail[0] : null;
    }
    const items = catalog.items.filter((entry) => entry.active && sameWords(norm(entry.name), wanted, loose));
    if (items.length === 1) {
      const ways = options.filter((option) => option.stockItemId === items[0].id && ofKind(option));
      const retail = ways.filter((option) => option.kind === "retail");
      if (!kind && retail.length === 1) return retail[0];
      return ways.length === 1 ? ways[0] : null;
    }
    if (loose || items.length) return null;
    const parts = wanted.split(" ");
    const fits = options.filter((option) => ofKind(option) && parts.every((part) => norm(option.name).split(" ").some((word) => word.startsWith(plural(part)))));
    return fits.length === 1 ? fits[0] : null;
  };
  const whole = matchOne(name, (wanted, loose) => pick(wanted, loose, null));
  if (whole) return whole;
  const words = norm(name).split(" ");
  const kinds = [...new Set(words.map((word) => KIND_WORDS[word]).filter(Boolean))];
  const rest = words.filter((word) => !KIND_WORDS[word]).join(" ");
  return kinds.length === 1 && rest ? matchOne(rest, (wanted, loose) => pick(wanted, loose, kinds[0])) : null;
}

export function findItem(name: string, catalog: Catalog): Catalog["items"][number] | null {
  const items = catalog.items.filter((item) => item.active);
  return matchOne(name, (wanted, loose) => {
    const exact = items.filter((item) => sameWords(norm(item.name), wanted, loose));
    if (exact.length === 1) return exact[0];
    if (exact.length > 1 || loose) return null;
    const fits = items.filter((item) => norm(item.name).split(" ").some((word) => word.startsWith(plural(wanted))) || norm(item.name).startsWith(wanted));
    return fits.length === 1 ? fits[0] : null;
  });
}

const minor = (value: number) => Math.round(value * 100);

function readSale(text: string, catalog: Catalog, quick: boolean): Parsed | null {
  const tokens = text.split(" ");
  // The payment word, and what follows it: an M-Pesa code, or who owes it.
  const at = tokens.findIndex((word) => payOf(word) !== null);
  // No payment word: still a sale of what's in the book, and how it was paid is asked.
  const payment = at < 0 ? null : payOf(tokens[at])!;
  const rest = at < 0 ? [] : tokens.slice(at + 1).filter((word) => word !== ",");
  const body = (at < 0 ? tokens : tokens.slice(0, at)).join(" ").replace(/\s*,\s*$/, "");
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
  let sum = 0;
  for (const [index, pair] of found.entries()) {
    // A number on its own after an item is the total they worked out: kept only if it's right.
    if (!pair.name && index > 0 && lines.length && pair.unitPrice === null) {
      if (index !== found.length - 1 || Math.round(pair.number * 100) !== sum) return null;
      continue;
    }
    const option = pair.name ? findOption(pair.name, catalog) : null;
    if (option) {
      if (pair.unitPrice !== null && !option.priceOpen && minor(pair.unitPrice) !== option.priceMinor) return null;
      const unitPrice = pair.unitPrice !== null && option.priceOpen ? minor(pair.unitPrice) : option.priceMinor;
      let money = pair.amount;
      // A bare 100 or more is money ("beef 500" is KSh 500), where it can't sensibly be a count.
      if (!money && !pair.unit && pair.number >= 100) {
        if (MEASURED.test(option.unit) || (unitPrice > 0 && minor(pair.number) >= unitPrice)) money = true;
        else return null;
      }
      if (money && option.priceOpen && pair.unitPrice === null) return null;
      lines.push({ optionId: option.id, ...(money ? { amountMinor: minor(pair.number) } : { quantity: pair.number }), ...(pair.unitPrice !== null && option.priceOpen ? { unitPriceMinor: minor(pair.unitPrice) } : {}) });
      sum += money ? minor(pair.number) : Math.round(pair.number * unitPrice);
      continue;
    }
    // Not in the book: a quick sale, only when it's plainly money ("sold 1200 cash", "sold sukuma 60 cash").
    const known = pair.name && (findItem(pair.name, catalog) || catalog.options.some((option) => norm(option.name).includes(norm(pair.name))));
    // Without a payment word, only plain money: "sold 1200", "sold sukuma ya 60"; never "nimeuza nyama mbili".
    if (known || pair.unitPrice !== null || (payment === null && (!quick || (pair.name ? !pair.amount : pair.number < 10)))) return null;
    if (!quick && !pair.amount) return null;
    lines.push({ name: pair.name ? pair.name.charAt(0).toUpperCase() + pair.name.slice(1) : "Sale", amountMinor: minor(pair.number) });
    sum += minor(pair.number);
  }
  return { kind: "sale", lines, payment, mpesaCode, customer };
}

/** "pork 34kg, and 6.9kg": a number with no name after an item is more of it (two pieces, two crates). */
function addUp(found: Pair[]): Pair[] | null {
  const out: Pair[] = [];
  for (const pair of found) {
    const before = out[out.length - 1];
    if (!pair.name && !pair.amount && before && !before.amount) {
      before.parts = [...(before.parts ?? [before.number]), pair.number];
      before.number = Math.round((before.number + pair.number) * 1000) / 1000;
      continue;
    }
    out.push({ ...pair });
  }
  return out;
}

export type Count = { itemId: string; quantity: number; parts?: number[] };

function readCounts(text: string, catalog: Catalog): Count[] | null {
  const found = pairs(text);
  if (!found || !found.length) return null;
  const counts: Count[] = [];
  for (const pair of addUp(found) ?? []) {
    const item = findItem(pair.name, catalog);
    if (!item || pair.amount) return null;
    counts.push({ itemId: item.id, quantity: pair.number, ...(pair.parts ? { parts: pair.parts } : {}) });
  }
  return new Set(counts.map((count) => count.itemId)).size === counts.length ? counts : null;
}

/**
 * A delivery, waste or own use: "received pork 10kg for 6000", "mzigo beef 30
 * goat 10", "pork 10kg imefika". undefined when it isn't one (read on); null
 * when it starts like one but doesn't fit (Zaina reads it).
 */
function readMove(text: string, catalog: Catalog): Parsed | null | undefined {
  const after = RECEIVED_AFTER.exec(text);
  const trailing = Boolean(after) && !RECEIVED_START.test(text);
  // How it was paid makes it a sale ("beef 2 cash in"), never a delivery.
  if (trailing && /\b(cash|kash|kesh|taslimu|mpesa|till|credit|deni)\b/.test(text)) return undefined;
  const moving = trailing && after ? `received ${(text.slice(0, after.index) + text.slice(after.index + after[0].length)).trim()}` : text;
  // A word after the item that didn't make a delivery ("beef 2 cash in"): read as usual.
  const unsure = trailing ? undefined : null;
  for (const [start, move] of [[RECEIVED_START, "received"], [WASTE_START, "waste"], [OWN_USE_START, "own_use"]] as const) {
    if (!start.test(moving)) continue;
    let body = moving.replace(start, "").replace(/^stock\b\s*:?\s*/, "");
    let costMinor: number | null = null;
    let paidFrom: "cash" | "mpesa" | "owner" | "credit" | null = null;
    if (move === "received") {
      body = body.replace(/\b(for|cost|costing|kwa|bei)\s+(?:ksh\s+)?(\d+(?:\.\d+)?)(\s*\/=)?/, (_match, _word, value) => { costMinor = minor(Number(value)); return " "; });
      body = body.replace(/\b(?:paid\s+)?(?:by\s+|from\s+|with\s+)?(cash|mpesa|m-pesa|owner|credit|deni)\s*$/, (_match, word) => { paidFrom = word === "deni" ? "credit" : word === "m-pesa" ? "mpesa" : word; return " "; });
    }
    const found = pairs(body.replace(/\s+/g, " ").trim());
    // "received pork 10kg 6000", "… ksh 6000": what it cost, after the quantity.
    const tail = found?.at(-1);
    if (move === "received" && found && found.length > 1 && tail && !tail.name && costMinor === null && (tail.amount || tail.number >= 100)) {
      costMinor = minor(tail.number);
      found.pop();
    }
    if (!found || !found.length) return unsure;
    const items: Array<{ itemId: string; quantity: number }> = [];
    for (const pair of addUp(found) ?? []) {
      const item = findItem(pair.name, catalog);
      if (!item || pair.amount || pair.number <= 0 || items.some((entry) => entry.itemId === item.id)) return unsure;
      items.push({ itemId: item.id, quantity: pair.number });
    }
    const paid = costMinor ? paidFrom ?? "owner" : null;
    if (items.length > 1) return { kind: "moves", move, items, costMinor, paidFrom: paid };
    return { kind: "move", move, itemId: items[0].itemId, quantity: items[0].quantity, costMinor, paidFrom: paid };
  }
  return undefined;
}

/** What a message means for the shop book, or null to let Zaina read it. */
export function readShopMessage(raw: string, catalog: Catalog): Parsed | null {
  // "Now stock pork 34kg", "please received beef 10": the small words in front aren't the entry.
  const text = normalize(raw).replace(/^((now|please|pls|plz|ok|okay|sawa|so|then|tafadhali|sasa)\b[\s,:]*)+/, "");
  if (!text || text.length > 400) return null;

  const cancel = CANCEL_LAST.exec(text);
  if (cancel) {
    const reason = cancel[6].replace(/^(because|coz|kwa sababu)\s+/, "").trim();
    return reason.length >= 3 ? { kind: "cancel_last", reason: reason.charAt(0).toUpperCase() + reason.slice(1) } : null;
  }

  if (OPENING_START.test(text)) {
    const body = text.replace(OPENING_START, "").replace(COUNT_WORD, "").trim();
    if (!body) return { kind: "guide", flow: "opening", counts: [], cashMinor: null, tillMinor: null };
    const counts = readCounts(body, catalog);
    return counts ? { kind: "counts", which: "opening", counts } : null;
  }

  if (STOCK_QUESTION.test(text)) {
    // "stock" alone starts the morning count while there isn't one (src/shop/whatsapp.ts decides).
    return /^(stock|stoki|count|hesabu)$/.test(text) ? { kind: "guide", flow: "opening", counts: [], cashMinor: null, tillMinor: null, loose: true } : { kind: "stock" };
  }

  if (/^(stock|stoki) (in|out)\b/.test(text) === false && LOOSE_START.test(text)) {
    const counts = readCounts(text.replace(LOOSE_START, "").trim(), catalog);
    if (counts) return { kind: "counts", which: "opening", counts, loose: true };
  }

  if (CLOSE_START.test(text)) {
    let body = text.replace(CLOSE_START, "").replace(COUNT_WORD, "");
    let cashMinor: number | null = null;
    let tillMinor: number | null = null;
    body = body.replace(/\b(cash|kesh|taslimu)\s+(?:ksh\s+)?(\d+(?:\.\d+)?)\b/, (_match, _word, value) => { cashMinor = minor(Number(value)); return " "; });
    body = body.replace(/\b(mpesa|m-pesa|till)\s+(?:ksh\s+)?(\d+(?:\.\d+)?)\b/, (_match, _word, value) => { tillMinor = minor(Number(value)); return " "; });
    const trimmed = body.replace(/\s+/g, " ").replace(/^(the\s+)?(day|siku)\b\s*/, "").trim();
    const counts = trimmed ? readCounts(trimmed, catalog) : [];
    if (counts === null) return null;
    // Anything missing (an item's count, the cash) is asked for, one question at a time.
    const counted = new Set(counts.map((count) => count.itemId));
    if (cashMinor === null || catalog.items.some((item) => item.active && !counted.has(item.id))) return { kind: "guide", flow: "close", counts, cashMinor, tillMinor };
    return { kind: "close", counts, cashMinor, tillMinor };
  }

  const moved = readMove(text, catalog);
  if (moved !== undefined) return moved;

  // "pork 5 left", "remaining: pork 5, beef 3": what's on the shelf now.
  if (SHELF_WORD.test(text)) {
    const counts = readCounts(text.replace(SHELF_WORDS, " ").replace(/^\s*:?\s*/, "").replace(/\s+/g, " ").trim(), catalog);
    if (counts) return { kind: "shelf", counts };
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

const NONE = /^(0|none|nothing|finished|zero|hakuna|imeisha|zimeisha|sifuri|nil)$/;

/** The one number in an answer ("12", "12.5 kg", "17,700", "nusu", "hakuna"), or null. */
export function readNumber(text: string): number | null {
  // "0ksh", "ksh500", "6.9kg": the number and its unit apart first.
  const spaced = normalize(text).replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2");
  const plain = spaced.replace(/\b(kg|kgs|kilo|kilos|ksh|kes|sh|bob|shillings|pcs|pieces?|vipande|sahani|plates?|left|only|tu|iko|imebaki|zimebaki)\b|\/=/g, " ").replace(/\s+/g, " ").trim();
  if (NONE.test(plain)) return 0;
  return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : null;
}

/** How a sale was paid, as answered: "cash", "M-Pesa", "mpesa SLK4H7XQ2P", "credit Mama Njeri". Null when it isn't one. */
export function readPayment(raw: string): { payment: Payment; mpesaCode: string | null; customer: string | null } | null {
  const tokens = normalize(raw).replace(/^(paid|by|in|kwa|na|via)\s+/, "").split(" ").filter((word) => word && word !== ",");
  const payment = tokens.length ? payOf(tokens[0]) : null;
  if (!payment) return null;
  const rest = tokens.slice(1);
  if (payment === "mpesa") {
    if (!rest.length) return { payment, mpesaCode: null, customer: null };
    return rest.length === 1 && CODE.test(rest[0]) ? { payment, mpesaCode: rest[0].toUpperCase(), customer: null } : null;
  }
  if (payment === "credit") {
    const customer = rest.join(" ").replace(/^(to|for|kwa)\s+/, "").trim();
    return { payment, mpesaCode: null, customer: customer ? customer.replace(/\b\w/g, (letter) => letter.toUpperCase()) : null };
  }
  return rest.length ? null : { payment, mpesaCode: null, customer: null };
}
