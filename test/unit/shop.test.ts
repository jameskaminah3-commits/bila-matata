// The shop book's arithmetic (src/shop/reckon.ts), checked by hand on a butcher's day.

import assert from "node:assert/strict";
import { test } from "node:test";
import { paymentOf, priceLine, profitOf, qty, reckonDay, sellingPriceOf, type DayInput, type SellOption } from "../../src/shop/reckon.ts";

const beef = { id: "beef", name: "Beef", unit: "kg", costMinor: 55_000, lowLevel: 5 };
const goat = { id: "goat", name: "Goat", unit: "kg", costMinor: null, lowLevel: null };
const options: SellOption[] = [
  { id: "beef-retail", stockItemId: "beef", name: "Beef", kind: "retail", unit: "kg", priceMinor: 75_000, uses: 1, active: true },
  { id: "beef-wholesale", stockItemId: "beef", name: "Beef wholesale", kind: "wholesale", unit: "kg", priceMinor: 68_000, uses: 1, active: true },
  // A plate of fried beef uses a quarter kilo.
  { id: "beef-fry", stockItemId: "beef", name: "Beef fry plate", kind: "cooked", unit: "plate", priceMinor: 35_000, uses: 0.25, active: true },
  { id: "goat-retail", stockItemId: "goat", name: "Goat", kind: "retail", unit: "kg", priceMinor: 85_000, uses: 1, active: true },
  { id: "cutting", stockItemId: null, name: "Cutting", kind: "service", unit: "job", priceMinor: 5_000, uses: 0, active: true },
];

const line = (option: SellOption, quantity: number, unitPriceMinor = option.priceMinor) => ({
  stockItemId: option.stockItemId, stockUsed: quantity * option.uses, quantity, totalMinor: Math.round(quantity * unitPriceMinor), unitPriceMinor, listPriceMinor: option.priceMinor, kind: option.kind,
});
const [retail, wholesale, fry, goatRetail, cutting] = options;

function butchersDay(): DayInput {
  return {
    items: [beef, goat],
    options,
    opening: new Map([["beef", 42], ["goat", 18]]),
    closing: new Map([["beef", 12.5], ["goat", 6]]),
    closed: true,
    moves: [
      { stockItemId: "beef", kind: "received", quantity: 30, costMinor: 30 * 55_000, paidFrom: "cash" },
      { stockItemId: "beef", kind: "waste", quantity: 1.5, costMinor: null, paidFrom: null },
    ],
    sales: [
      { soldBy: "wanjiku", payment: "cash", totalMinor: 20 * 75_000, voided: false, lines: [line(retail, 20)] },
      // Wholesale, at a price agreed at the counter.
      { soldBy: "otieno", payment: "mpesa", totalMinor: 30 * 66_000, voided: false, lines: [line(wholesale, 30, 66_000)] },
      { soldBy: "wanjiku", payment: "mpesa", totalMinor: 8 * 35_000 + 5_000, voided: false, lines: [line(fry, 8), line(cutting, 1)] },
      { soldBy: "otieno", payment: "credit", totalMinor: 12 * 85_000, voided: false, lines: [line(goatRetail, 12)] },
      // Cancelled: counts for nothing.
      { soldBy: "otieno", payment: "cash", totalMinor: 75_000, voided: true, lines: [line(retail, 1)] },
    ],
    expenses: [{ category: "Charcoal", amountMinor: 50_000, paidFrom: "cash" }, { category: "Rent", amountMinor: 300_000, paidFrom: "owner" }],
    openingFloatMinor: 2_000_000,
    // 300 shillings short of what the drawer should hold.
    cashCountedMinor: 2_000_000 + 1_500_000 - 50_000 - 1_650_000 - 30_000,
    tillReportedMinor: 30 * 66_000 + 8 * 35_000 + 5_000,
  };
}

test("stock that left without a sale, per item, at its selling price", () => {
  const day = reckonDay(butchersDay());
  const beefRow = day.items.find((item) => item.id === "beef")!;
  // Sold: 20 retail + 30 wholesale + 8 plates × 0.25 = 52 kg.
  assert.equal(beefRow.sold, 52);
  // Expected on the shelf: 42 + 30 − 1.5 − 52 = 18.5; counted 12.5, so 6 kg left without a sale.
  assert.equal(beefRow.expected, 18.5);
  assert.equal(beefRow.unrecorded, 6);
  // At the retail price per kilo.
  assert.equal(beefRow.unrecordedMinor, 6 * 75_000);
  assert.equal(day.items.find((item) => item.id === "goat")!.unrecorded, 0);
  assert.equal(day.unrecordedMinor, 450_000);
});

test("cash expected is the float and cash sales, less what was paid out of the drawer", () => {
  const day = reckonDay(butchersDay());
  // 20,000 float + 15,000 cash sales − 500 charcoal − 16,500 beef delivery paid in cash = 18,000.
  assert.equal(day.cash.expectedMinor, 1_800_000);
  // Counted 300 short.
  assert.equal(day.cash.differenceMinor, -30_000);
  assert.equal(day.mpesa.differenceMinor, 0);
  assert.equal(day.toExplainMinor, 450_000 + 30_000);
});

test("sales by payment, by kind and by person; cancelled sales and agreed prices shown apart", () => {
  const day = reckonDay(butchersDay());
  assert.deepEqual(day.sales.byPayment, { cash: 1_500_000, mpesa: 1_980_000 + 285_000, credit: 1_020_000, online: 0, on_delivery: 0 });
  assert.equal(day.sales.totalMinor, 1_500_000 + 1_980_000 + 285_000 + 1_020_000);
  assert.deepEqual(day.sales.byKind, { retail: 1_500_000 + 1_020_000, wholesale: 1_980_000, cooked: 280_000, service: 5_000 });
  assert.deepEqual(day.sales.byPerson.wanjiku, { count: 2, totalMinor: 1_785_000 });
  assert.deepEqual(day.sales.voided, { count: 1, totalMinor: 75_000 });
  assert.equal(day.sales.priceChanged, 1);
});

test("before the evening count, nothing is called missing; low stock still shows", () => {
  const input = { ...butchersDay(), closing: new Map<string, number>(), closed: false, cashCountedMinor: null, tillReportedMinor: null };
  const day = reckonDay(input);
  assert.equal(day.items[0].unrecorded, null);
  assert.equal(day.unrecordedMinor, 0);
  assert.equal(day.cash.differenceMinor, null);
  assert.equal(day.toExplainMinor, 0);
  // 18.5 kg expected, low at 5: not low. With 3 kg counted, it is.
  assert.equal(day.items[0].low, false);
  assert.equal(reckonDay({ ...butchersDay(), closing: new Map([["beef", 3], ["goat", 6]]) }).items[0].low, true);
});

test("profit: sales less the cost of what left, waste and expenses; unknown costs are named", () => {
  const input = butchersDay();
  const profit = profitOf([beef, goat], [{ ...input, reckoning: reckonDay(input) }]);
  const beefProfit = profit.items.find((item) => item.id === "beef")!;
  // 58 kg left the shop (52 sold, 6 unrecorded), at 550 a kilo.
  assert.equal(beefProfit.out, 58);
  assert.equal(beefProfit.unitCostMinor, 55_000);
  assert.equal(beefProfit.costMinor, 58 * 55_000);
  assert.equal(beefProfit.salesMinor, 1_500_000 + 1_980_000 + 280_000);
  assert.equal(beefProfit.grossMinor, 3_760_000 - 3_190_000);
  assert.equal(beefProfit.wasteMinor, 1.5 * 55_000);
  // Goat has no cost yet: its profit isn't guessed.
  assert.deepEqual(profit.missingCost, ["Goat"]);
  assert.equal(profit.expensesMinor, 350_000);
  assert.equal(profit.serviceSalesMinor, 5_000);
  assert.equal(profit.netMinor, profit.grossMinor - profit.wasteMinor - 350_000);
  assert.equal(profit.cashShortMinor, 30_000);
});

test("a sale by weight, or by the money asked for (nipe ya 500)", () => {
  assert.deepEqual(priceLine(retail, { quantity: 0.5 }), { quantity: 0.5, unitPriceMinor: 75_000, totalMinor: 37_500, stockUsed: 0.5 });
  // 500 shillings of beef at 750 a kilo: two-thirds of a kilo.
  assert.deepEqual(priceLine(retail, { amountMinor: 50_000 }), { quantity: 0.667, unitPriceMinor: 75_000, totalMinor: 50_000, stockUsed: 0.667 });
  assert.equal(priceLine(fry, { quantity: 2 })!.stockUsed, 0.5);
  assert.equal(priceLine(retail, { quantity: 0 }), null);
  assert.equal(priceLine(retail, { quantity: -1 }), null);
  assert.equal(priceLine(retail, { amountMinor: 0 }), null);
});

test("quantities keep three decimals; the selling price per stock unit prefers retail", () => {
  assert.equal(qty(0.1 + 0.2), 0.3);
  assert.equal(sellingPriceOf("beef", options), 75_000);
  assert.equal(sellingPriceOf("goat", options), 85_000);
  assert.equal(sellingPriceOf("nothing", options), null);
});

test("online orders: in the sales and the stock; the till counts what was paid to it, the drawer only what's handed in", () => {
  const input = butchersDay();
  input.sales.push(
    // Paid to the shop's own till through its order link.
    { soldBy: null, channel: "online", payment: "mpesa", totalMinor: 2 * 75_000, voided: false, lines: [line(retail, 2)] },
    // Paid through the link another way: in neither the drawer nor the till.
    { soldBy: null, channel: "online", payment: "online", totalMinor: 75_000, voided: false, lines: [line(retail, 1)] },
    // To be paid on delivery, not yet handed in.
    { soldBy: null, channel: "online", payment: "on_delivery", totalMinor: 4 * 35_000, voided: false, lines: [line(fry, 4)] },
  );
  const plain = reckonDay(butchersDay());
  const day = reckonDay(input);
  assert.deepEqual(day.sales.byChannel.online, { count: 3, totalMinor: 150_000 + 75_000 + 140_000 });
  assert.equal(day.sales.byChannel.counter.count, 4);
  assert.deepEqual([day.sales.byPayment.online, day.sales.byPayment.on_delivery], [75_000, 140_000]);
  assert.equal(day.mpesa.expectedMinor, plain.mpesa.expectedMinor + 150_000, "the till's M-Pesa includes the orders paid to it");
  assert.equal(day.cash.expectedMinor, plain.cash.expectedMinor, "nothing in the drawer until it's handed in");
  assert.deepEqual(day.sales.byPerson.online, { count: 3, totalMinor: 365_000 });
  const beefOut = day.items.find((item) => item.id === "beef")!;
  assert.equal(beefOut.sold, plain.items.find((item) => item.id === "beef")!.sold + 3 + 1, "the online beef left the shelf");
});

test("an online order's payment, as the book counts it", () => {
  assert.deepEqual(paymentOf([]), { payment: "on_delivery", code: null });
  assert.deepEqual(paymentOf([{ method: "mpesa_code", amount: "175000", code: "QK12ABC34D" }]), { payment: "mpesa", code: "QK12ABC34D" });
  assert.deepEqual(paymentOf([{ method: "mpesa_express", amount: 50_000, code: null }]), { payment: "mpesa", code: null });
  assert.deepEqual(paymentOf([{ method: "paystack", amount: 90_000, code: null }, { method: "mpesa_code", amount: 10_000, code: "QK12ABC34D" }]), { payment: "online", code: null });
  assert.deepEqual(paymentOf([{ method: "cash", amount: 1_000, code: null }]), { payment: "cash", code: null });
});

test("overnight: last night's count against this morning's; before a count, what's on hand comes from last night", () => {
  const input = butchersDay();
  input.lastNight = new Map([["beef", 43.5], ["goat", 18]]);
  const day = reckonDay(input);
  const beefRow = day.items.find((item) => item.id === "beef")!;
  assert.deepEqual([beefRow.lastNight, beefRow.overnight, beefRow.overnightMinor], [43.5, 1.5, 1.5 * 75_000]);
  assert.equal(day.items.find((item) => item.id === "goat")!.overnight, 0);
  assert.equal(day.overnightMinor, 112_500);
  assert.equal(day.toExplainMinor, reckonDay(butchersDay()).toExplainMinor + 112_500);
  assert.equal(beefRow.onHand, 12.5, "counted at the close: the count");

  const morning = butchersDay();
  morning.lastNight = new Map([["beef", 40]]);
  morning.opening = new Map();
  morning.closing = new Map();
  morning.closed = false;
  const early = reckonDay(morning).items.find((item) => item.id === "beef")!;
  // 40 + 30 received − 1.5 waste − 52 sold (20 retail, 30 wholesale, 2 in the fry; the voided kilo doesn't count).
  assert.deepEqual([early.overnight, early.expected, early.onHand], [null, null, qty(40 + 30 - 1.5 - 20 - 30 - 2)]);
});

test("profit counts what went overnight as stock that left", () => {
  const plainDay = { ...butchersDay(), reckoning: reckonDay(butchersDay()) };
  const withNight = butchersDay();
  withNight.lastNight = new Map([["beef", 43.5]]);
  const nightDay = { ...withNight, reckoning: reckonDay(withNight) };
  const plain = profitOf([beef, goat], [plainDay]);
  const night = profitOf([beef, goat], [nightDay]);
  assert.equal(night.items[0].out, plain.items[0].out + 1.5);
  assert.equal(night.costMinor, plain.costMinor + 1.5 * 55_000);
  assert.equal(night.overnightMinor, 112_500);
});
