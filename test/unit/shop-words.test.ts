// The counter's short WhatsApp messages, read without the model (src/shop/words.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { readNumber, readShopMessage } from "../../src/shop/words.ts";
import type { Catalog } from "../../src/shop/store.ts";

const item = (id: string, name: string, unit: string) => ({ id, name, unit, costMinor: null, lowLevel: null, active: true, position: 0 });
const option = (id: string, stockItemId: string | null, name: string, kind: string, unit: string, priceMinor: number, priceOpen = false) => ({ id, stockItemId, name, kind, unit, priceMinor, uses: 1, priceOpen, active: true, position: 0, priceItemId: null });
const catalog: Catalog = {
  items: [item("beef", "Beef", "kg"), item("goat", "Goat", "kg"), item("chicken", "Chicken", "piece")],
  options: [
    option("beef-r", "beef", "Beef", "retail", "kg", 75_000),
    option("beef-w", "beef", "Beef wholesale", "wholesale", "kg", 68_000, true),
    option("fry", "beef", "Beef fry plate", "cooked", "plate", 35_000),
    option("goat-r", "goat", "Goat", "retail", "kg", 85_000),
    option("chicken-r", "chicken", "Chicken", "retail", "piece", 65_000),
  ],
};
const read = (text: string) => readShopMessage(text, catalog);

test("a sale: the item, how much, and how it was paid", () => {
  assert.deepEqual(read("beef 2 cash"), { kind: "sale", lines: [{ optionId: "beef-r", quantity: 2 }], payment: "cash", mpesaCode: null, customer: null });
  assert.deepEqual(read("Sold beef 2kg cash."), read("beef 2 cash"));
  assert.deepEqual(read("beef 1/2, goat ½ mpesa SLK4H7XQ2P"), { kind: "sale", lines: [{ optionId: "beef-r", quantity: 0.5 }, { optionId: "goat-r", quantity: 0.5 }], payment: "mpesa", mpesaCode: "SLK4H7XQ2P", customer: null });
  assert.deepEqual(read("chickens 3 credit hotel baraka"), { kind: "sale", lines: [{ optionId: "chicken-r", quantity: 3 }], payment: "credit", mpesaCode: null, customer: "Hotel Baraka" });
  assert.deepEqual(read("beef fry plate 4 m-pesa"), { kind: "sale", lines: [{ optionId: "fry", quantity: 4 }], payment: "mpesa", mpesaCode: null, customer: null });
});

test("by the money asked for, and a wholesale price agreed at the counter", () => {
  assert.deepEqual(read("beef ya 500 cash")?.kind === "sale" && (read("beef ya 500 cash") as any).lines, [{ optionId: "beef-r", amountMinor: 50_000 }]);
  assert.deepEqual((read("beef 500/= cash") as any).lines, [{ optionId: "beef-r", amountMinor: 50_000 }]);
  assert.deepEqual((read("beef wholesale 30 @660 credit Mama Njeri") as any).lines, [{ optionId: "beef-w", quantity: 30, unitPriceMinor: 66_000 }]);
  // A set price can't be changed in a message: Zaina asks instead.
  assert.equal(read("beef 2 @500 cash"), null);
});

test("a quick sale with no item: only when it's plainly money", () => {
  assert.deepEqual(read("sold 1200 cash"), { kind: "sale", lines: [{ name: "Sale", amountMinor: 120_000 }], payment: "cash", mpesaCode: null, customer: null });
  assert.deepEqual((read("sold sukuma 60 mpesa") as any).lines, [{ name: "Sukuma", amountMinor: 6_000 }]);
  // Without "sold", an unknown name is Zaina's to read.
  assert.equal(read("sukuma 60 cash"), null);
});

test("counts, the close, deliveries, waste and money out", () => {
  assert.deepEqual(read("Morning: beef 42, goat 18, chicken 25"), { kind: "counts", which: "opening", counts: [{ itemId: "beef", quantity: 42 }, { itemId: "goat", quantity: 18 }, { itemId: "chicken", quantity: 25 }] });
  assert.deepEqual(read("close"), { kind: "guide", flow: "close", counts: [], cashMinor: null, tillMinor: null });
  assert.deepEqual(read("Asubuhi"), { kind: "guide", flow: "opening", counts: [], cashMinor: null, tillMinor: null });
  // What's missing is asked for, one question at a time.
  assert.deepEqual(read("funga beef 12 goat 6"), { kind: "guide", flow: "close", counts: [{ itemId: "beef", quantity: 12 }, { itemId: "goat", quantity: 6 }], cashMinor: null, tillMinor: null });
  assert.deepEqual(read("close beef 12.5 goat 6 chicken 20 cash 17,700 mpesa 22600"), { kind: "close", counts: [{ itemId: "beef", quantity: 12.5 }, { itemId: "goat", quantity: 6 }, { itemId: "chicken", quantity: 20 }], cashMinor: 1_770_000, tillMinor: 2_260_000 });
  assert.deepEqual(read("received beef 30 for 16500 cash"), { kind: "move", move: "received", itemId: "beef", quantity: 30, costMinor: 1_650_000, paidFrom: "cash" });
  assert.deepEqual(read("waste beef 1.5kg"), { kind: "move", move: "waste", itemId: "beef", quantity: 1.5, costMinor: null, paidFrom: null });
  assert.deepEqual(read("paid transport 300"), { kind: "expense", category: "Transport", amountMinor: 30_000, paidFrom: "cash" });
  assert.deepEqual(read("paid rent 15000 owner"), { kind: "expense", category: "Rent", amountMinor: 1_500_000, paidFrom: "owner" });
  assert.deepEqual(read("cancel last sale, wrong cut"), { kind: "cancel_last", reason: "Wrong cut" });
});

test("anything unsure goes to Zaina, never a guess", () => {
  // "beef 2" alone is a sale whose payment is asked (below); not a guess.
  assert.equal((read("beef 2") as any)?.payment, null);
  for (const text of ["how much did we sell today?", "pork 2 cash", "beef 2 pesa", "beef 2kg 1400 cash", "chicken 120 cash", "beef cash", "morning beef 42 pork 3", "beef 2 mpesa not-a-code", "cancel last sale", "change beef price to 800", "nimeuza nyama mbili"]) {
    assert.equal(read(text), null, text);
  }
});

test("written the way people write at a counter: Swahili, number first, typos, the total", () => {
  const sale = (text: string) => (read(text) as any)?.lines;
  assert.deepEqual(sale("2kg beef cash"), [{ optionId: "beef-r", quantity: 2 }]);
  assert.deepEqual(sale("2 kilo beef, 1 goat cash"), [{ optionId: "beef-r", quantity: 2 }, { optionId: "goat-r", quantity: 1 }]);
  assert.deepEqual(sale("beef nusu kilo cash"), [{ optionId: "beef-r", quantity: 0.5 }]);
  assert.equal(read("beef kilo moja na robo tatu goat cash"), null, "unclear: Zaina asks");
  assert.deepEqual(sale("beef robo cash"), [{ optionId: "beef-r", quantity: 0.25 }]);
  assert.deepEqual(sale("beef 1/2kg mpesa"), [{ optionId: "beef-r", quantity: 0.5 }]);
  assert.deepEqual(sale("kuku 2 cash"), [{ optionId: "chicken-r", quantity: 2 }]);
  assert.deepEqual(sale("nyama ya mbuzi 1 cash"), [{ optionId: "goat-r", quantity: 1 }]);
  assert.deepEqual(sale("Beff 2 cash"), [{ optionId: "beef-r", quantity: 2 }], "one letter off");
  assert.deepEqual(sale("Beef 2kg 1500 cash"), [{ optionId: "beef-r", quantity: 2 }], "the total they worked out, checked");
  assert.deepEqual(sale("beef 2kg @ 750 cash"), [{ optionId: "beef-r", quantity: 2 }], "the set price, written out");
  assert.equal((read("beef 2 m pesa") as any).payment, "mpesa");
  assert.equal((read("beef 2 lipa na mpesa") as any).payment, "mpesa");
  assert.equal((read("beef 2 kash") as any).payment, "cash");
});

test("a bare 100 or more is money, never 500 kg", () => {
  assert.deepEqual((read("beef 500 cash") as any).lines, [{ optionId: "beef-r", amountMinor: 50_000 }]);
  assert.deepEqual((read("beef 120 kg cash") as any).lines, [{ optionId: "beef-r", quantity: 120 }], "with its unit, it's the quantity");
  assert.deepEqual((read("chicken 1300 cash") as any).lines, [{ optionId: "chicken-r", amountMinor: 130_000 }]);
});

test("an answer to one question: the number in it", () => {
  for (const [text, value] of [["12", 12], ["12.5 kg", 12.5], ["17,700", 17_700], ["ksh 1,100", 1_100], ["nusu", 0.5], ["hakuna", 0], ["0", 0], ["imebaki 3", 3]] as const) assert.equal(readNumber(text), value, text);
  for (const text of ["what?", "12 and 5", "beef 2 cash"]) assert.equal(readNumber(text), null, text);
});

test("ways of selling that share a name: told apart by a kind word, retail without one", () => {
  const pork: Catalog = {
    items: [item("pork", "Pork", "kg"), item("chicken", "Chicken", "kg")],
    options: [
      option("pork-r", "pork", "Pork", "retail", "kg", 55_000),
      option("pork-w", "pork", "Pork", "wholesale", "kg", 40_000),
      option("pork-c", "pork", "Pork", "cooked", "kg", 65_000),
      option("chicken-r", "chicken", "Chicken", "retail", "kg", 70_000),
      option("chicken-c", "chicken", "Chicken", "cooked", "kg", 90_000),
    ],
  };
  const lineOf = (text: string) => { const parsed = readShopMessage(text, pork) as any; return parsed?.kind === "sale" ? parsed.lines[0].optionId : null; };
  assert.equal(lineOf("pork 1.5 mpesa SLK4H7XQ2P"), "pork-r");
  assert.equal(lineOf("pork wholesale 10 cash"), "pork-w");
  assert.equal(lineOf("wholesale pork 10 cash"), "pork-w");
  assert.equal(lineOf("pork jumla 10 cash"), "pork-w");
  assert.equal(lineOf("chicken cooked 2 cash"), "chicken-c");
  assert.equal(lineOf("kuku choma 1 cash"), "chicken-c");
  assert.equal(lineOf("kuku 1 cash"), "chicken-r");
  // A kind this item isn't sold as: not guessed.
  assert.equal(lineOf("chicken wholesale 3 cash"), null);
  // The original catalogue is unchanged: a way named with its kind still matches whole.
  assert.equal((read("beef fry plate 4 cash") as any).lines[0].optionId, "fry");
  assert.equal((read("beef 2 cash") as any).lines[0].optionId, "beef-r");
});

test("by the money, said any way; without how it was paid, the sale is still read and the payment asked", async () => {
  const { readPayment } = await import("../../src/shop/words.ts");
  const pork: Catalog = {
    items: [item("pork", "Pork", "kg")],
    options: [option("pork-r", "pork", "Pork", "retail", "kg", 55_000), option("pork-c", "pork", "Pork", "cooked", "kg", 65_000)],
  };
  const sale = (text: string) => readShopMessage(text, pork) as any;
  for (const text of ["100ksh cooked pork cash", "ksh 100 cooked pork cash", "kshs 100 cooked pork cash", "Ksh.100 cooked pork cash", "cooked pork 100 cash", "cooked pork ya 100 cash", "100/= cooked pork cash", "100 bob cooked pork cash"]) {
    assert.deepEqual(sale(text)?.lines, [{ optionId: "pork-c", amountMinor: 10_000 }], text);
    assert.equal(sale(text).payment, "cash", text);
  }
  for (const text of ["100ksh cooked pork", "ksh 100 cooked pork", "cooked pork 100", "pork choma ya 250"]) {
    assert.equal(sale(text)?.kind, "sale", text);
    assert.equal(sale(text).payment, null, text);
    assert.equal(sale(text).lines[0].amountMinor > 0, true, text);
  }
  assert.deepEqual(sale("pork 2").lines, [{ optionId: "pork-r", quantity: 2 }]);
  // Without a payment word: what's in the book, or "sold 1200" (plainly money); never a guess.
  assert.deepEqual((readShopMessage("sold 1200", pork) as any)?.lines, [{ name: "Sale", amountMinor: 120_000 }]);
  assert.equal((readShopMessage("sold 1200", pork) as any)?.payment, null);
  assert.equal(readShopMessage("sukuma 60", pork), null);
  assert.deepEqual((readShopMessage("sold sukuma ya 60", pork) as any)?.lines, [{ name: "Sukuma", amountMinor: 6_000 }]);
  assert.equal(readShopMessage("nimeuza nyama mbili", pork), null);
  assert.equal(readShopMessage("sold 2", pork), null);
  assert.deepEqual(readShopMessage("how much pork is left", pork), { kind: "stock" }, "answered from the book, not guessed");
  assert.equal(readShopMessage("pork", pork), null);
  // The answer to "how was it paid?".
  assert.deepEqual(readPayment("Cash"), { payment: "cash", mpesaCode: null, customer: null });
  assert.deepEqual(readPayment("Taslimu"), { payment: "cash", mpesaCode: null, customer: null });
  assert.deepEqual(readPayment("M-Pesa"), { payment: "mpesa", mpesaCode: null, customer: null });
  assert.deepEqual(readPayment("mpesa SLK4H7XQ2P"), { payment: "mpesa", mpesaCode: "SLK4H7XQ2P", customer: null });
  assert.deepEqual(readPayment("credit mama njeri"), { payment: "credit", mpesaCode: null, customer: "Mama Njeri" });
  assert.deepEqual(readPayment("deni"), { payment: "credit", mpesaCode: null, customer: null });
  assert.equal(readPayment("yes"), null);
  assert.equal(readPayment("cash 200"), null);
});

test("stock as people say it: deliveries in any words, several at once, the count word, the shelf, questions", () => {
  const delivery = (quantity: number, itemId = "beef") => ({ kind: "move", move: "received", itemId, quantity, costMinor: null, paidFrom: null });
  for (const text of ["added beef 10kg", "add beef 10", "new stock beef 10kg", "restock beef 10", "beef received 10kg", "beef 10kg imefika", "beef 10 in", "nimeongeza beef 10", "mzigo beef 10kg", "stock in beef 10", "bought beef 10kg", "received 10kg beef"]) {
    assert.deepEqual(read(text), delivery(10), text);
  }
  assert.deepEqual(read("delivery beef 10kg 6000"), { ...delivery(10), costMinor: 600_000, paidFrom: "owner" }, "the cost after the quantity");
  assert.deepEqual(read("mzigo beef 30 goat 10"), { kind: "moves", move: "received", items: [{ itemId: "beef", quantity: 30 }, { itemId: "goat", quantity: 10 }], costMinor: null, paidFrom: null });
  assert.deepEqual(read("waste beef 1 goat 0.5"), { kind: "moves", move: "waste", items: [{ itemId: "beef", quantity: 1 }, { itemId: "goat", quantity: 0.5 }], costMinor: null, paidFrom: null });
  // "stock …" is the morning count only while there isn't one (src/shop/whatsapp.ts asks after it); "morning stock …" always is.
  assert.deepEqual(read("stock beef 20 goat 8"), { kind: "counts", which: "opening", counts: [{ itemId: "beef", quantity: 20 }, { itemId: "goat", quantity: 8 }], loose: true });
  assert.deepEqual(read("morning stock beef 20kg goat 8kg"), { kind: "counts", which: "opening", counts: [{ itemId: "beef", quantity: 20 }, { itemId: "goat", quantity: 8 }] });
  assert.deepEqual(read("opening stock beef 20"), { kind: "counts", which: "opening", counts: [{ itemId: "beef", quantity: 20 }] });
  assert.deepEqual(read("closing stock beef 5 goat 2"), { kind: "guide", flow: "close", counts: [{ itemId: "beef", quantity: 5 }, { itemId: "goat", quantity: 2 }], cashMinor: null, tillMinor: null });
  for (const text of ["beef 5 left", "beef remaining 5kg", "beef imebaki 5", "left: beef 5"]) assert.deepEqual(read(text), { kind: "shelf", counts: [{ itemId: "beef", quantity: 5 }] }, text);
  for (const text of ["stock iko aje", "check stock", "how much beef is left?", "beef imebaki ngapi", "what's left"]) assert.deepEqual(read(text), { kind: "stock" }, text);
  assert.equal((read("stock") as any).loose, true);
  assert.deepEqual(read("Now stock beef 34kgs"), read("stock beef 34"), "a small word in front");
  // Counted in two pieces: added up, the pieces kept to show.
  assert.deepEqual(read("STOCK BEEF 34KG, and 6.9kg"), { kind: "counts", which: "opening", counts: [{ itemId: "beef", quantity: 40.9, parts: [34, 6.9] }], loose: true });
  assert.deepEqual(read("received beef 10 and 5"), delivery(15));
  assert.deepEqual(read('"received beef 10"'), delivery(10), "copied from an example, quotes and all");
  assert.deepEqual(read("\u201cpaid transport 300\u201d"), read("paid transport 300"));
  // A sale is still a sale, and a word that doesn't make a delivery leaves it to the sale reader.
  assert.deepEqual((read("beef 2 cash") as any).kind, "sale");
  assert.notEqual((read("beef 2 cash in") as any)?.kind, "move", "paid: a sale, not a delivery");
  assert.equal(read("received beef 10 beef 5"), null, "the same item twice: Zaina asks");
});

test("a number with its unit stuck on: 0ksh, ksh500, 6.9kg", () => {
  assert.equal(readNumber("0ksh"), 0);
  assert.equal(readNumber("ksh500"), 500);
  assert.equal(readNumber("6.9kg"), 6.9);
  assert.equal(readNumber("17,700"), readNumber("17700"));
});
