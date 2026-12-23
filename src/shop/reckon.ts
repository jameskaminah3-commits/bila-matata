// src/shop/reckon.ts
//
// The shop book's arithmetic, kept apart from the database so every figure
// can be checked by hand:
//
//   stock that left the shop  = opening + received − waste − own use − closing
//   unrecorded                = what left − what the recorded sales used
//   gone overnight            = last night's count − this morning's count (the shop
//                               is shut: nothing should leave between the two)
//   on hand now               = the evening count, else (this morning's count, else
//                               last night's) + received − waste − own use − sold
//   cash expected             = float + cash sales − cash expenses − deliveries paid in cash
//   M-Pesa expected           = M-Pesa sales (online orders paid to the shop's own till too)
//   online orders             = in the sales and the stock like any sale; paid through the
//                               payment link, in neither the drawer nor the till; paid on
//                               delivery, "to collect" until marked cash or M-Pesa
//   profit                    = sales − cost of the stock that left − waste − expenses
//
// Money is in minor units (cents) and stays whole; quantities carry three
// decimals (a kilo to the gram, a square foot to the thousandth).

export type StockItem = { id: string; name: string; unit: string; costMinor: number | null; lowLevel: number | null };
export type SellOption = { id: string; stockItemId: string | null; name: string; kind: string; unit: string; priceMinor: number; uses: number; active: boolean };
export type Move = { stockItemId: string; kind: "received" | "waste" | "own_use"; quantity: number; costMinor: number | null; paidFrom: string | null };
export type SaleLine = { stockItemId: string | null; stockUsed: number; quantity: number; totalMinor: number; unitPriceMinor: number; listPriceMinor: number; kind: string };
export type Payment = "cash" | "mpesa" | "credit" | "online" | "on_delivery";
export type Sale = { soldBy: string | null; payment: Payment; channel?: "counter" | "online"; totalMinor: number; voided: boolean; lines: SaleLine[] };
export type Expense = { category: string; amountMinor: number; paidFrom: "cash" | "mpesa" | "owner" };

/**
 * How an online order was paid, as the book counts money (the method that paid
 * most of it): M-Pesa to the shop's own till is the till's; the payment link's
 * other ways are in neither the drawer nor the till; nothing paid yet is to be
 * collected on delivery.
 */
export function paymentOf(paid: Array<{ method: string; amount: string | number; code: string | null }>): { payment: Payment; code: string | null } {
  const best = [...paid].sort((a, b) => Number(b.amount) - Number(a.amount))[0];
  if (!best || Number(best.amount) <= 0) return { payment: "on_delivery", code: null };
  if (best.method === "mpesa_code" || best.method === "mpesa_express") return { payment: "mpesa", code: best.code && /^[A-Z0-9]{8,12}$/.test(best.code) ? best.code : null };
  if (best.method === "cash") return { payment: "cash", code: null };
  return { payment: "online", code: null };
}

export type DayInput = {
  items: StockItem[];
  options: SellOption[];
  opening: Map<string, number>;
  closing: Map<string, number>;
  closed: boolean;
  moves: Move[];
  sales: Sale[];
  expenses: Expense[];
  openingFloatMinor: number;
  cashCountedMinor: number | null;
  tillReportedMinor: number | null;
  /** Each item at the end of the book's day before: its evening count, or what the book expected if it wasn't counted. */
  lastNight?: Map<string, number>;
};

export type ItemReckoning = {
  id: string;
  name: string;
  unit: string;
  opening: number | null;
  received: number;
  waste: number;
  ownUse: number;
  closing: number | null;
  /** What the recorded sales used. */
  sold: number;
  /** Opening + received − waste − own use − sold: what should be on the shelf now. */
  expected: number | null;
  /** What left without a recorded sale (once the evening count is in); negative means more was counted than expected. */
  unrecorded: number | null;
  /** The unrecorded stock at the price it sells for. */
  unrecordedMinor: number | null;
  /** At the end of the day before (its count, or what it expected). */
  lastNight: number | null;
  /** Last night − this morning: what went while the shop was shut (negative: more was counted). */
  overnight: number | null;
  overnightMinor: number | null;
  /** What should be on the shelf right now, with or without a morning count. */
  onHand: number | null;
  low: boolean;
};

export type DayReckoning = {
  items: ItemReckoning[];
  sales: {
    count: number;
    totalMinor: number;
    byPayment: Record<Payment, number>;
    /** At the counter, and online orders through Zaina. */
    byChannel: { counter: { count: number; totalMinor: number }; online: { count: number; totalMinor: number } };
    byKind: Record<string, number>;
    byPerson: Record<string, { count: number; totalMinor: number }>;
    voided: { count: number; totalMinor: number };
    /** Lines sold at a price other than the option's own. */
    priceChanged: number;
  };
  cash: { floatMinor: number; salesMinor: number; expensesMinor: number; deliveriesMinor: number; expectedMinor: number; countedMinor: number | null; differenceMinor: number | null };
  mpesa: { expectedMinor: number; reportedMinor: number | null; differenceMinor: number | null };
  /** Stock that left without a sale, at its selling price (only what's missing, never what's over). */
  unrecordedMinor: number;
  /** Stock gone overnight, at its selling price (only what's missing). */
  overnightMinor: number;
  /** Everything the team should account for: unrecorded stock, plus cash and M-Pesa short. */
  toExplainMinor: number;
};

/** Three decimals, so 0.1 + 0.2 reads as 0.3. */
export function qty(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** What one unit of stock sells for: the retail way first, then the first that sells it. */
export function sellingPriceOf(itemId: string, options: SellOption[]): number | null {
  const ways = options.filter((option) => option.stockItemId === itemId && option.uses > 0);
  const way = ways.find((option) => option.active && option.kind.toLowerCase() === "retail") ?? ways.find((option) => option.active) ?? ways[0];
  return way ? way.priceMinor / way.uses : null;
}

export function reckonDay(input: DayInput): DayReckoning {
  const live = input.sales.filter((sale) => !sale.voided);
  const items = input.items.map((item): ItemReckoning => {
    const sum = (kind: Move["kind"]) => qty(input.moves.filter((move) => move.stockItemId === item.id && move.kind === kind).reduce((total, move) => total + move.quantity, 0));
    const received = sum("received");
    const waste = sum("waste");
    const ownUse = sum("own_use");
    const sold = qty(live.flatMap((sale) => sale.lines).filter((line) => line.stockItemId === item.id).reduce((total, line) => total + line.stockUsed, 0));
    const opening = input.opening.has(item.id) ? input.opening.get(item.id)! : null;
    const closing = input.closing.has(item.id) ? input.closing.get(item.id)! : null;
    const expected = opening === null ? null : qty(opening + received - waste - ownUse - sold);
    const unrecorded = expected === null || closing === null ? null : qty(expected - closing);
    const price = sellingPriceOf(item.id, input.options);
    const unrecordedMinor = unrecorded === null || price === null ? null : Math.round(unrecorded * price);
    const lastNight = input.lastNight?.has(item.id) ? input.lastNight.get(item.id)! : null;
    const overnight = lastNight === null || opening === null ? null : qty(lastNight - opening);
    const start = opening ?? lastNight;
    const onHand = closing ?? (start === null ? null : qty(start + received - waste - ownUse - sold));
    return {
      id: item.id, name: item.name, unit: item.unit,
      opening, received, waste, ownUse, closing, sold, expected, unrecorded, unrecordedMinor,
      lastNight, overnight, overnightMinor: overnight === null || price === null ? null : Math.round(overnight * price), onHand,
      low: item.lowLevel !== null && onHand !== null && onHand <= item.lowLevel,
    };
  });

  const byPayment: Record<Payment, number> = { cash: 0, mpesa: 0, credit: 0, online: 0, on_delivery: 0 };
  const byChannel = { counter: { count: 0, totalMinor: 0 }, online: { count: 0, totalMinor: 0 } };
  const byKind: Record<string, number> = {};
  const byPerson: Record<string, { count: number; totalMinor: number }> = {};
  let priceChanged = 0;
  for (const sale of live) {
    byPayment[sale.payment] += sale.totalMinor;
    const channel = byChannel[sale.channel ?? "counter"];
    channel.count += 1;
    channel.totalMinor += sale.totalMinor;
    const person = sale.channel === "online" ? "online" : sale.soldBy ?? "unknown";
    byPerson[person] ??= { count: 0, totalMinor: 0 };
    byPerson[person].count += 1;
    byPerson[person].totalMinor += sale.totalMinor;
    for (const line of sale.lines) {
      byKind[line.kind] = (byKind[line.kind] ?? 0) + line.totalMinor;
      if (line.unitPriceMinor !== line.listPriceMinor) priceChanged += 1;
    }
  }
  const voided = input.sales.filter((sale) => sale.voided);

  const cashExpenses = input.expenses.filter((expense) => expense.paidFrom === "cash").reduce((total, expense) => total + expense.amountMinor, 0);
  const cashDeliveries = input.moves.filter((move) => move.kind === "received" && move.paidFrom === "cash").reduce((total, move) => total + (move.costMinor ?? 0), 0);
  const cashExpected = input.openingFloatMinor + byPayment.cash - cashExpenses - cashDeliveries;
  const cashDifference = input.cashCountedMinor === null ? null : input.cashCountedMinor - cashExpected;
  const mpesaDifference = input.tillReportedMinor === null ? null : input.tillReportedMinor - byPayment.mpesa;
  const unrecordedMinor = items.reduce((total, item) => total + Math.max(0, item.unrecordedMinor ?? 0), 0);
  const overnightMinor = items.reduce((total, item) => total + Math.max(0, item.overnightMinor ?? 0), 0);

  return {
    items,
    sales: {
      count: live.length,
      totalMinor: live.reduce((total, sale) => total + sale.totalMinor, 0),
      byPayment, byChannel, byKind, byPerson,
      voided: { count: voided.length, totalMinor: voided.reduce((total, sale) => total + sale.totalMinor, 0) },
      priceChanged,
    },
    cash: { floatMinor: input.openingFloatMinor, salesMinor: byPayment.cash, expensesMinor: cashExpenses, deliveriesMinor: cashDeliveries, expectedMinor: cashExpected, countedMinor: input.cashCountedMinor, differenceMinor: cashDifference },
    mpesa: { expectedMinor: byPayment.mpesa, reportedMinor: input.tillReportedMinor, differenceMinor: mpesaDifference },
    unrecordedMinor,
    overnightMinor,
    toExplainMinor: unrecordedMinor + overnightMinor + Math.max(0, -(cashDifference ?? 0)) + Math.max(0, -(mpesaDifference ?? 0)),
  };
}

// ── Profit over a period ──

export type ItemProfit = {
  id: string;
  name: string;
  unit: string;
  /** Bought in the period, and what it cost. */
  bought: number;
  boughtMinor: number;
  /** Cost of one unit: the average paid in the period, else the price typed in, else unknown. */
  unitCostMinor: number | null;
  /** What left the shop: counted where the day was closed with both counts, else what sales used. */
  out: number;
  salesMinor: number;
  costMinor: number | null;
  wasteMinor: number | null;
  /** Sales − cost of what left (before waste and expenses). */
  grossMinor: number | null;
  /** Gross profit per unit that left. */
  perUnitMinor: number | null;
};

export type PeriodProfit = {
  days: number;
  closedDays: number;
  items: ItemProfit[];
  salesMinor: number;
  /** Sales of services that use no stock (cutting, delivery). */
  serviceSalesMinor: number;
  costMinor: number;
  wasteMinor: number;
  expensesMinor: number;
  expensesByCategory: Record<string, number>;
  boughtMinor: number;
  grossMinor: number;
  netMinor: number;
  /** Items whose cost is unknown: their profit isn't counted until a cost is set. */
  missingCost: string[];
  unrecordedMinor: number;
  overnightMinor: number;
  cashShortMinor: number;
};

export function profitOf(items: StockItem[], days: Array<DayInput & { reckoning: DayReckoning }>): PeriodProfit {
  const moves = days.flatMap((day) => day.moves);
  const lines = days.flatMap((day) => day.sales.filter((sale) => !sale.voided).flatMap((sale) => sale.lines));
  const itemProfits = items.map((item): ItemProfit => {
    const received = moves.filter((move) => move.stockItemId === item.id && move.kind === "received");
    const bought = qty(received.reduce((total, move) => total + move.quantity, 0));
    const priced = received.filter((move) => move.costMinor !== null);
    const pricedQty = priced.reduce((total, move) => total + move.quantity, 0);
    const boughtMinor = priced.reduce((total, move) => total + (move.costMinor ?? 0), 0);
    const unitCostMinor = pricedQty > 0 ? boughtMinor / pricedQty : item.costMinor;
    // What left: a closed day with both counts says it exactly (sold and unrecorded); otherwise the sales.
    // And what went overnight, before the day's morning count: it left too.
    const out = qty(days.reduce((total, day) => {
      const row = day.reckoning.items.find((entry) => entry.id === item.id);
      if (!row) return total;
      return total + (day.closed && row.unrecorded !== null ? row.sold + row.unrecorded : row.sold) + Math.max(0, row.overnight ?? 0);
    }, 0));
    const wasted = qty(moves.filter((move) => move.stockItemId === item.id && (move.kind === "waste" || move.kind === "own_use")).reduce((total, move) => total + move.quantity, 0));
    const salesMinor = lines.filter((line) => line.stockItemId === item.id).reduce((total, line) => total + line.totalMinor, 0);
    const costMinor = unitCostMinor === null ? null : Math.round(out * unitCostMinor);
    const wasteMinor = unitCostMinor === null ? null : Math.round(wasted * unitCostMinor);
    const grossMinor = costMinor === null ? null : salesMinor - costMinor;
    return {
      id: item.id, name: item.name, unit: item.unit,
      bought, boughtMinor, unitCostMinor: unitCostMinor === null ? null : Math.round(unitCostMinor),
      out, salesMinor, costMinor, wasteMinor, grossMinor,
      perUnitMinor: grossMinor === null || out <= 0 ? null : Math.round(grossMinor / out),
    };
  });
  const expensesByCategory: Record<string, number> = {};
  for (const expense of days.flatMap((day) => day.expenses)) expensesByCategory[expense.category] = (expensesByCategory[expense.category] ?? 0) + expense.amountMinor;
  const expensesMinor = Object.values(expensesByCategory).reduce((total, amount) => total + amount, 0);
  const serviceSalesMinor = lines.filter((line) => line.stockItemId === null).reduce((total, line) => total + line.totalMinor, 0);
  const salesMinor = lines.reduce((total, line) => total + line.totalMinor, 0);
  const costMinor = itemProfits.reduce((total, item) => total + (item.costMinor ?? 0), 0);
  const wasteMinor = itemProfits.reduce((total, item) => total + (item.wasteMinor ?? 0), 0);
  const grossMinor = salesMinor - costMinor;
  return {
    days: days.length,
    closedDays: days.filter((day) => day.closed).length,
    items: itemProfits,
    salesMinor, serviceSalesMinor, costMinor, wasteMinor, expensesMinor, expensesByCategory,
    boughtMinor: itemProfits.reduce((total, item) => total + item.boughtMinor, 0),
    grossMinor,
    netMinor: grossMinor - wasteMinor - expensesMinor,
    missingCost: itemProfits.filter((item) => item.unitCostMinor === null && (item.out > 0 || item.salesMinor > 0)).map((item) => item.name),
    unrecordedMinor: days.reduce((total, day) => total + day.reckoning.unrecordedMinor, 0),
    overnightMinor: days.reduce((total, day) => total + day.reckoning.overnightMinor, 0),
    cashShortMinor: days.reduce((total, day) => total + Math.max(0, -(day.reckoning.cash.differenceMinor ?? 0)), 0),
  };
}

/** A sale line's price: by quantity, or by the money the customer asked for ("nipe ya 500"), in the option's unit. */
export function priceLine(option: Pick<SellOption, "priceMinor" | "uses">, ask: { quantity?: number; amountMinor?: number; unitPriceMinor?: number }): { quantity: number; unitPriceMinor: number; totalMinor: number; stockUsed: number } | null {
  const unitPriceMinor = ask.unitPriceMinor ?? option.priceMinor;
  if (!Number.isFinite(unitPriceMinor) || unitPriceMinor < 0) return null;
  let quantity: number;
  let totalMinor: number;
  if (ask.amountMinor !== undefined) {
    if (!Number.isInteger(ask.amountMinor) || ask.amountMinor <= 0 || unitPriceMinor <= 0) return null;
    totalMinor = ask.amountMinor;
    quantity = qty(ask.amountMinor / unitPriceMinor);
  } else {
    if (ask.quantity === undefined || !Number.isFinite(ask.quantity) || ask.quantity <= 0) return null;
    quantity = qty(ask.quantity);
    totalMinor = Math.round(quantity * unitPriceMinor);
  }
  if (quantity <= 0 || quantity > 100_000) return null;
  return { quantity, unitPriceMinor, totalMinor, stockUsed: Math.round(quantity * option.uses * 10_000) / 10_000 };
}
