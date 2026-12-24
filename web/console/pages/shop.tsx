// web/console/pages/shop.tsx
//
// The shop book: the counter's day for a business with people behind it
// (src/shop). Four tabs:
//   Sell     the attendant's screen: the morning count, a sale in three
//            taps, stock in and money out, and the evening close. Sales
//            made without a signal wait on the phone and send themselves.
//   Today    managers: the day as it stands, live.
//   Report   managers: profit per item, expenses, waste and shortages.
//   Set up   managers: what the shop holds and the ways it sells each.
// Attendants count blind: they never see the cash or stock the book expects.

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, businessPath } from "../api.ts";
import { go } from "../app.tsx";
import { atLeast, type Role } from "../types.ts";
import { Button, Empty, ErrorLine, Field, Message, Tabs, Toggle, useAction, useEvery, useLoad } from "../ui.tsx";

// ── What the server sends ──

type Item = { id: string; name: string; unit: string; costMinor: number | null; lowLevel: number | null; active: boolean; position: number };
type Option = { id: string; stockItemId: string | null; name: string; kind: string; unit: string; priceMinor: number; uses: number; priceOpen: boolean; active: boolean; position: number; priceItemId: string | null };
type Payment = "cash" | "mpesa" | "credit" | "online" | "on_delivery";
type OnlineItem = { id: string; name: string; price_display: string; status: "active" | "hidden" };
type SaleLine = { name: string; kind: string; unit: string; quantity: number; unitPriceMinor: number; listPriceMinor: number; totalMinor: number };
type SaleRow = { id: string; soldAt: string; soldBy: string | null; soldByName: string | null; payment: Payment; channel: "counter" | "online"; orderReference: string | null; orderCancelled: boolean; mpesaCode: string | null; customer: string | null; totalMinor: number; voided: boolean; voidReason: string | null; lines: SaleLine[] };
type MoveRow = { id: string; stockItemId: string; kind: "received" | "waste" | "own_use"; quantity: number; costMinor: number | null; paidFrom: string | null; supplier: string | null; note: string | null; recordedAt: string; recordedByName: string | null };
type ExpenseRow = { id: string; category: string; amountMinor: number; paidFrom: string; note: string | null; recordedAt: string; recordedByName: string | null };
type ItemReckoning = { id: string; name: string; unit: string; opening: number | null; received: number; waste: number; ownUse: number; closing: number | null; sold: number; expected: number | null; unrecorded: number | null; unrecordedMinor: number | null; lastNight: number | null; overnight: number | null; overnightMinor: number | null; onHand: number | null; low: boolean };
type Reckoning = {
  items: ItemReckoning[];
  sales: { count: number; totalMinor: number; byPayment: Record<Payment, number>; byChannel: { counter: { count: number; totalMinor: number }; online: { count: number; totalMinor: number } }; byKind: Record<string, number>; byPerson: Record<string, { count: number; totalMinor: number }>; voided: { count: number; totalMinor: number }; priceChanged: number };
  cash: { floatMinor: number; salesMinor: number; expensesMinor: number; deliveriesMinor: number; expectedMinor: number; countedMinor: number | null; differenceMinor: number | null };
  mpesa: { expectedMinor: number; reportedMinor: number | null; differenceMinor: number | null };
  unrecordedMinor: number;
  overnightMinor: number;
  toExplainMinor: number;
};
type DayBase = { day: string; closed: boolean; closedAt: string | null; closedByName: string | null; counts: { opening: Record<string, number>; closing: Record<string, number> }; sales: SaleRow[]; moves: MoveRow[]; expenses: ExpenseRow[] };
type FullDay = DayBase & { full: true; reckoning: Reckoning; people: Record<string, string>; note: string | null; lastNight: { day: string; counted: boolean } | null };
type ToCollect = { id: string; orderReference: string | null; totalMinor: number; lines: Array<{ name: string; quantity: number; unit: string }> };
type AttendantDay = DayBase & { full: false; toCollect: ToCollect[]; mine: { count: number; totalMinor: number; cashMinor: number; mpesaMinor: number; creditMinor: number } };
type Day = FullDay | AttendantDay;
type Shop = { enabled: false } | { enabled: true; manager: boolean; today: string; time_zone: string; opening_float_minor: number; remind_at?: string; items: Item[]; options: Option[]; day: Day; yesterday_open: string | null };
type Period = {
  from: string; to: string; days: number; closedDays: number;
  items: Array<{ id: string; name: string; unit: string; bought: number; boughtMinor: number; unitCostMinor: number | null; out: number; salesMinor: number; costMinor: number | null; wasteMinor: number | null; grossMinor: number | null; perUnitMinor: number | null }>;
  salesMinor: number; serviceSalesMinor: number; costMinor: number; wasteMinor: number; expensesMinor: number; expensesByCategory: Record<string, number>; boughtMinor: number; grossMinor: number; netMinor: number; missingCost: string[]; unrecordedMinor: number; overnightMinor: number; cashShortMinor: number;
  daily: Array<{ day: string; closed: boolean; salesMinor: number; onlineMinor: number; cashMinor: number; mpesaMinor: number; creditMinor: number; expensesMinor: number; unrecordedMinor: number; overnightMinor: number; cashDifferenceMinor: number | null; mpesaDifferenceMinor: number | null; closedByName: string | null }>;
  byPerson: Record<string, { name: string; count: number; totalMinor: number; shortMinor: number }>;
};

// ── Small helpers ──

const ksh = (minor: number | null | undefined) => (minor === null || minor === undefined ? "—" : `KSh ${Math.round(minor / 100).toLocaleString("en-US")}`);
const signed = (minor: number | null) => (minor === null ? "—" : minor === 0 ? "Matches" : minor < 0 ? `${ksh(-minor)} short` : `${ksh(minor)} over`);
const amount = (value: number | null | undefined) => (value === null || value === undefined ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: 3 }));
const time = (at: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const plusDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const PAYMENTS: Array<{ id: "cash" | "mpesa" | "credit"; label: string }> = [{ id: "cash", label: "Cash" }, { id: "mpesa", label: "M-Pesa" }, { id: "credit", label: "Credit" }];
/** A sale's lines: the counter's way ("Beef 2 kg"), or an online order's, as the customer ordered ("2 × Beef 1 kg, Delivery"). */
const linesText = (lines: Array<{ name: string; kind?: string; quantity: number; unit: string }>, online: boolean) =>
  lines.map((line) => (!online ? `${line.name}${line.kind === "wholesale" || line.kind === "cooked" ? ` (${line.kind})` : ""} ${amount(line.quantity)} ${line.unit}` : line.unit === "trip" || line.unit === "order" ? line.name : `${amount(line.quantity)} × ${line.name}`)).join(", ");
const paidChip = (sale: SaleRow) => (sale.payment === "mpesa" ? "M-Pesa" : sale.payment === "credit" ? `Credit: ${sale.customer}` : sale.payment === "online" ? "Paid online" : sale.payment === "on_delivery" ? "To collect" : "Cash");
const KIND_LABEL: Record<string, string> = { retail: "Retail", wholesale: "Wholesale", cooked: "Cooked", service: "Services" };
const kindLabel = (kind: string) => KIND_LABEL[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
const ref = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
/** Weights get quarter steps; pieces and plates whole ones. */
const quickAmounts = (unit: string) => (/^(kg|kilo|kgs|kilos|l|litre|litres)$/i.test(unit) ? [0.25, 0.5, 1, 2] : [1, 2, 3, 5]);

type Tab = "sell" | "today" | "report" | "setup";

export function ShopPage(props: { businessId: string; role: Role; tab: string | null }) {
  const manager = atLeast(props.role, "manager");
  const shop = useLoad(() => api<Shop>("GET", businessPath(props.businessId, "/shop")), [props.businessId]);
  const tab: Tab = manager && (props.tab === "today" || props.tab === "report" || props.tab === "setup") ? props.tab : "sell";
  const setTab = (next: Tab) => go({ businessId: props.businessId, page: "shop", id: next === "sell" ? null : next });
  const data = shop.data;

  if (shop.error) return <div className="page"><ErrorLine error={shop.error} /></div>;
  if (!data) return <div className="page"><p className="muted">Loading the shop book…</p></div>;
  if (!data.enabled) {
    return (
      <div className="page">
        <Empty title="The shop book isn't on" icon="ledger">The shop book records your counter's day: the morning stock, every sale, money in and out, and the evening close. Ask the Bila Matata team under Help &amp; support to turn it on.</Empty>
      </div>
    );
  }
  return (
    <div className="page shop">
      <div className="page-head">
        <h1>Shop book</h1>
        <p className="muted">{dayLabel(data.today)}{data.day.closed ? " · closed" : ""}</p>
      </div>
      {manager ? <Tabs label="Shop book" active={tab} onChange={setTab} tabs={[{ id: "sell", label: "Sell" }, { id: "today", label: "Today" }, { id: "report", label: "Report" }, { id: "setup", label: "Set up" }]} /> : null}
      {tab === "sell" ? <SellTab businessId={props.businessId} shop={data} manager={manager} reload={shop.reload} /> : null}
      {tab === "today" ? <TodayTab businessId={props.businessId} shop={data} /> : null}
      {tab === "report" ? <ReportTab businessId={props.businessId} today={data.today} /> : null}
      {tab === "setup" ? <SetupTab businessId={props.businessId} shop={data} reload={shop.reload} /> : null}
    </div>
  );
}

// ── Sell: the counter ──

type CartLine = { key: string; option: Option; mode: "quantity" | "amount"; value: string; price: string; label?: string };
/** A sale by its money alone, for what isn't in the book: the smallest shop's whole counter. */
const QUICK: Option = { id: "", stockItemId: null, name: "Quick sale", kind: "other", unit: "sale", priceMinor: 0, uses: 1, priceOpen: false, active: true, position: 0, priceItemId: null };
const isQuick = (option: Option) => option.id === "";
/** Cooked meat by the kilo is asked for by the money ("100 bob of choma"): its line opens on By money. */
const byMoneyFirst = (option: Option) => isQuick(option) || (option.kind === "cooked" && /^(kg|g|kgs|kilo)$/i.test(option.unit) && !option.priceOpen);
type Queued = { day: string; body: Record<string, unknown>; label: string; problem?: string };

function useQueue(businessId: string, onSent: () => void) {
  const storageKey = `zaina-shop-queue:${businessId}`;
  const read = (): Queued[] => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    } catch {
      return [];
    }
  };
  const [queue, setQueue] = useState<Queued[]>(read);
  const save = (next: Queued[]) => {
    setQueue(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // A full or blocked store: the queue lives in this tab only.
    }
  };
  const flush = useCallback(async () => {
    const waiting = read();
    if (!waiting.length) return;
    let changed = false;
    const left: Queued[] = [];
    for (const entry of waiting) {
      if (entry.problem) {
        left.push(entry);
        continue;
      }
      try {
        await api("POST", businessPath(businessId, `/shop/days/${entry.day}/sales`), entry.body);
        changed = true;
      } catch (error) {
        const retry = error instanceof ApiError && (error.status === 0 || error.status >= 500);
        left.push(retry ? entry : { ...entry, problem: error instanceof Error ? error.message : "It couldn't be saved." });
        if (!retry) changed = true;
      }
    }
    save(left);
    if (changed) onSent();
  }, [businessId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEvery(() => void flush(), 15_000, [flush]);
  useEffect(() => {
    void flush();
    const online = () => void flush();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [flush]);
  return { queue, add: (entry: Queued) => save([...read(), entry]), drop: (index: number) => save(read().filter((_, at) => at !== index)), flush };
}

function SellTab(props: { businessId: string; shop: Extract<Shop, { enabled: true }>; manager: boolean; reload: () => Promise<void> }) {
  const { shop } = props;
  // Yesterday's book left open is closed first (a close after midnight).
  const [dayChoice, setDayChoice] = useState<string | null>(null);
  const day = dayChoice ?? shop.today;
  const dayView = useLoad(() => (day === shop.today ? Promise.resolve(shop.day) : api<Day>("GET", businessPath(props.businessId, `/shop/days/${day}`))), [day, shop]);
  const view = dayView.data;
  const items = shop.items.filter((item) => item.active);
  const options = shop.options.filter((option) => option.active);
  const queue = useQueue(props.businessId, () => void props.reload());
  const refresh = async () => { await props.reload(); if (day !== shop.today) await dayView.reload(); };

  if (!view) return <p className="muted">Loading…</p>;
  const openingDone = items.length > 0 && items.every((item) => view.counts.opening[item.id] !== undefined);

  return (
    <div className="stack">
      {shop.yesterday_open && day === shop.today ? (
        <section className="card shop-notice">
          <strong>Yesterday's book is still open.</strong>
          <p className="muted small">Close {dayLabel(shop.yesterday_open)} with its evening count and cash before starting today.</p>
          <div><Button kind="primary" onClick={() => setDayChoice(shop.yesterday_open)}>Close {dayLabel(shop.yesterday_open)}</Button></div>
        </section>
      ) : null}
      {day !== shop.today ? (
        <p className="shop-banner">Writing {dayLabel(day)}'s book. <button type="button" className="link" onClick={() => setDayChoice(null)}>Back to today</button></p>
      ) : null}
      {!items.length && !options.length ? (
        <p className="shop-banner">Record each sale by its money with Quick sale. {props.manager ? "To count stock too, add what the shop holds under Set up." : "A manager can add the shop's items under Set up."}</p>
      ) : null}
      {queue.queue.length ? <QueueNotice queue={queue.queue} onDrop={queue.drop} onRetry={() => void queue.flush()} /> : null}
      {view.closed ? (
        <ClosedCard view={view} manager={props.manager} />
      ) : (
        <>
          {items.length ? <CountCard key={`${day}-opening`} businessId={props.businessId} day={day} kind="opening" items={items} counts={view.counts.opening} done={openingDone} started={view.sales.some((sale) => !sale.voided) || view.moves.length > 0} onSaved={refresh} /> : null}
          <Counter businessId={props.businessId} day={day} options={options} items={shop.items} onSold={refresh} onQueued={queue.add} />
          <ToCollectCard businessId={props.businessId} view={view} onChanged={refresh} />
          <TheirSales businessId={props.businessId} view={view} onChanged={refresh} />
          <StockAndMoney businessId={props.businessId} day={day} items={items} view={view} onSaved={refresh} />
          <CloseCard businessId={props.businessId} day={day} items={items} view={view} onClosed={async () => { setDayChoice(null); await refresh(); }} />
        </>
      )}
    </div>
  );
}

function QueueNotice(props: { queue: Queued[]; onDrop: (index: number) => void; onRetry: () => void }) {
  const waiting = props.queue.filter((entry) => !entry.problem).length;
  return (
    <section className="card shop-queue" role="status">
      {waiting ? <p><strong>{waiting} sale{waiting === 1 ? "" : "s"} waiting to send.</strong> They're kept on this phone and send themselves when the connection is back. <button type="button" className="link" onClick={props.onRetry}>Send now</button></p> : null}
      {props.queue.map((entry, index) => entry.problem ? (
        <p key={index} className="message error">Not saved: {entry.label}. {entry.problem} <button type="button" className="link" onClick={() => props.onDrop(index)}>Dismiss</button></p>
      ) : null)}
    </section>
  );
}

/** What a late morning count was taken as, kept for the day while the page reloads around it. */
type AddedBack = Array<{ item_id: string; counted: number; opening: number }>;
const addedBackNotes = new Map<string, AddedBack>();

function CountCard(props: { businessId: string; day: string; kind: "opening" | "closing"; items: Item[]; counts: Record<string, number>; done: boolean; started: boolean; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(!props.done);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(props.items.map((item) => [item.id, props.counts[item.id] === undefined ? "" : String(props.counts[item.id])])));
  const noteKey = `${props.businessId}:${props.day}`;
  const [addedBack, setAddedBack] = useState<AddedBack>(() => addedBackNotes.get(noteKey) ?? []);
  const action = useAction();
  const itemOf = (id: string) => props.items.find((item) => item.id === id);
  // Counted after the first sale: the shelf then, so the morning is worked back (store.ts).
  const late = props.started && props.items.some((item) => props.counts[item.id] === undefined);
  if (!open) {
    return (
      <section className="card shop-done">
        <p><span className="shop-tick" aria-hidden="true">✓</span> Morning count done: {props.items.map((item) => `${item.name} ${amount(props.counts[item.id])} ${item.unit}`).join(" · ")}</p>
        {addedBack.length ? <p className="muted small">Counted after sales had started, so what left since was added back: {addedBack.map((entry) => `${itemOf(entry.item_id)?.name} ${amount(entry.counted)} counted → ${amount(entry.opening)} ${itemOf(entry.item_id)?.unit} this morning`).join(" · ")}.</p> : null}
        <div><Button small kind="ghost" onClick={() => setOpen(true)}>Change</Button></div>
      </section>
    );
  }
  const save = () => action.run(async () => {
    const counts = props.items.filter((item) => values[item.id] !== "").map((item) => ({ item_id: item.id, quantity: Number(values[item.id]) }));
    if (counts.length < props.items.length) throw new Error("Count every item: enter 0 for one that's finished.");
    const saved = await api<{ added_back?: AddedBack }>("PUT", businessPath(props.businessId, `/shop/days/${props.day}/counts`), { kind: props.kind, counts });
    addedBackNotes.set(noteKey, saved.added_back ?? []);
    setAddedBack(saved.added_back ?? []);
    await props.onSaved();
    setOpen(false);
  });
  return (
    <section className="card stack-tight">
      <h2>Morning count</h2>
      <p className="muted small">{late
        ? "Sales are already in today's book: count what's on the shelf now. What's been sold since the morning is added back for you. Enter 0 for anything finished."
        : "Weigh or count what's in stock before the first sale. Enter 0 for anything finished."}</p>
      <form className="shop-counts" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {props.items.map((item) => (
          <label key={item.id} className="shop-count">
            <span>{item.name}</span>
            <span className="shop-input-unit"><input inputMode="decimal" value={values[item.id]} onChange={(event) => setValues({ ...values, [item.id]: event.target.value.replace(/[^0-9.]/g, "") })} placeholder="0" aria-label={`${item.name} in ${item.unit}`} /><em>{item.unit}</em></span>
          </label>
        ))}
        <div className="actions start"><Button kind="primary" type="submit" busy={action.busy}>Save morning count</Button></div>
      </form>
      <Message message={action.message} />
    </section>
  );
}

function Counter(props: { businessId: string; day: string; options: Option[]; items: Item[]; onSold: () => Promise<void>; onQueued: (entry: Queued) => void }) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [payment, setPayment] = useState<Payment>("cash");
  const [code, setCode] = useState("");
  const [customer, setCustomer] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  const groups = useMemo(() => {
    const byKind = new Map<string, Option[]>();
    for (const option of props.options) byKind.set(option.kind, [...(byKind.get(option.kind) ?? []), option]);
    return [...byKind.entries()];
  }, [props.options]);

  const add = (option: Option) => {
    setDone(null);
    setCart([...cart, { key: ref(), option, mode: byMoneyFirst(option) ? "amount" : "quantity", value: "", price: String(option.priceMinor / 100), label: "" }]);
  };
  const update = (key: string, change: Partial<CartLine>) => setCart(cart.map((line) => (line.key === key ? { ...line, ...change } : line)));
  const priceOf = (line: CartLine) => (line.option.priceOpen && line.price !== "" ? Math.round(Number(line.price) * 100) : line.option.priceMinor);
  const totalOf = (line: CartLine) => {
    const value = Number(line.value);
    if (!line.value || !Number.isFinite(value) || value <= 0) return 0;
    return line.mode === "amount" ? Math.round(value * 100) : Math.round(value * priceOf(line));
  };
  const total = cart.reduce((sum, line) => sum + totalOf(line), 0);
  const ready = cart.length > 0 && cart.every((line) => totalOf(line) > 0) && (payment !== "credit" || customer.trim());

  const sell = () => action.run(async () => {
    const body = {
      client_ref: ref(), payment,
      mpesa_code: payment === "mpesa" && code.trim() ? code.trim().toUpperCase() : undefined,
      customer: customer.trim() || undefined,
      lines: cart.map((line) => isQuick(line.option) ? { name: line.label?.trim() || "Sale", amount: Number(line.value) } : ({
        option_id: line.option.id,
        ...(line.mode === "amount" ? { amount: Number(line.value) } : { quantity: Number(line.value) }),
        ...(line.option.priceOpen ? { unit_price: priceOf(line) / 100 } : {}),
      })),
    };
    const label = `${cart.map((line) => (isQuick(line.option) ? line.label?.trim() || "Quick sale" : line.option.name)).join(", ")}, ${ksh(total)} ${payment === "mpesa" ? "M-Pesa" : payment}`;
    try {
      await api("POST", businessPath(props.businessId, `/shop/days/${props.day}/sales`), body);
      setDone(`Sold: ${label}.`);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) {
        // No signal: kept on the phone, sent later, never counted twice.
        props.onQueued({ day: props.day, body, label });
        setDone(`Kept on this phone: ${label}. It sends when the connection is back.`);
      } else {
        throw error;
      }
    }
    setCart([]);
    setCode("");
    setCustomer("");
    setPayment("cash");
    await props.onSold().catch(() => {});
  });

  return (
    <section className="card stack-tight shop-counter">
      <h2>Sell</h2>
      {groups.map(([kind, options]) => (
        <div key={kind} className="stack-tight">
          {groups.length > 1 ? <p className="shop-kind">{kindLabel(kind)}</p> : null}
          <div className="shop-tiles">
            {options.map((option) => (
              <button key={option.id} type="button" className="shop-tile" onClick={() => add(option)}>
                <strong>{option.name}</strong>
                <span>{option.priceOpen ? "Price agreed" : `${ksh(option.priceMinor)} / ${option.unit}`}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="stack-tight">
        {groups.length ? <p className="shop-kind">Anything else</p> : null}
        <div className="shop-tiles">
          <button type="button" className="shop-tile shop-tile-quick" onClick={() => add(QUICK)}>
            <strong>Quick sale</strong>
            <span>Any amount, no stock</span>
          </button>
        </div>
      </div>
      {cart.length ? (
        <div className="shop-cart stack-tight">
          {cart.map((line) => (
            <div key={line.key} className="shop-line">
              <div className="shop-line-head">
                <strong>{line.option.name}{props.options.some((other) => other.id !== line.option.id && other.name.trim().toLowerCase() === line.option.name.trim().toLowerCase()) ? <span className="muted"> · {kindLabel(line.option.kind)}</span> : null}</strong>
                <span className="shop-line-total">{ksh(totalOf(line))}</span>
                <button type="button" className="icon-button" aria-label={`Remove ${line.option.name}`} onClick={() => setCart(cart.filter((entry) => entry.key !== line.key))}>×</button>
              </div>
              {isQuick(line.option) ? (
                <div className="shop-quick">
                  <span className="shop-input-unit"><em>KSh</em><input inputMode="decimal" value={line.value} placeholder="1200" aria-label="Amount, in shillings" onChange={(event) => update(line.key, { value: event.target.value.replace(/[^0-9.]/g, "") })} /></span>
                  <input className="shop-quick-name" value={line.label ?? ""} maxLength={80} placeholder="What was it? (optional)" aria-label="What was sold (optional)" onChange={(event) => update(line.key, { label: event.target.value })} />
                </div>
              ) : <>
              <div className="segmented small" role="radiogroup" aria-label="Sell by">
                <button type="button" role="radio" aria-checked={line.mode === "quantity"} className={line.mode === "quantity" ? "on" : ""} onClick={() => update(line.key, { mode: "quantity", value: "" })}>By {line.option.unit}</button>
                <button type="button" role="radio" aria-checked={line.mode === "amount"} className={line.mode === "amount" ? "on" : ""} onClick={() => update(line.key, { mode: "amount", value: "" })}>By money</button>
              </div>
              {line.mode === "quantity" ? (
                <div className="shop-quick">
                  {quickAmounts(line.option.unit).map((value) => (
                    <button key={value} type="button" className={`chip-button${line.value === String(value) ? " on" : ""}`} onClick={() => update(line.key, { value: String(value) })}>{value === 0.25 ? "¼" : value === 0.5 ? "½" : value}</button>
                  ))}
                  <span className="shop-input-unit"><input inputMode="decimal" value={line.value} placeholder="0" aria-label={`How many ${line.option.unit}`} onChange={(event) => update(line.key, { value: event.target.value.replace(/[^0-9.]/g, "") })} /><em>{line.option.unit}</em></span>
                </div>
              ) : (
                <div className="shop-quick">
                  <span className="shop-input-unit"><em>KSh</em><input inputMode="decimal" value={line.value} placeholder="500" aria-label="Money asked for, in shillings" onChange={(event) => update(line.key, { value: event.target.value.replace(/[^0-9.]/g, "") })} /></span>
                  {line.value && priceOf(line) > 0 ? <span className="muted small">≈ {amount(Math.round((Number(line.value) * 100 / priceOf(line)) * 1000) / 1000)} {line.option.unit}</span> : null}
                </div>
              )}
              {line.option.priceOpen ? (
                <label className="shop-price">Price per {line.option.unit} <span className="shop-input-unit"><em>KSh</em><input inputMode="decimal" value={line.price} onChange={(event) => update(line.key, { price: event.target.value.replace(/[^0-9.]/g, "") })} /></span></label>
              ) : null}
              </>}
            </div>
          ))}
          <div className="shop-pay">
            <div className="segmented" role="radiogroup" aria-label="Paid by">
              {PAYMENTS.map((entry) => <button key={entry.id} type="button" role="radio" aria-checked={payment === entry.id} className={payment === entry.id ? "on" : ""} onClick={() => setPayment(entry.id)}>{entry.label}</button>)}
            </div>
            {payment === "mpesa" ? <Field label="M-Pesa code" hint="From the customer's confirmation message. One code pays for one sale."><input value={code} maxLength={12} autoCapitalize="characters" placeholder="SLK4H7XQ2P" onChange={(event) => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} /></Field> : null}
            {payment === "credit" ? <Field label="Who owes it"><input value={customer} maxLength={80} required placeholder="Hotel Baraka" onChange={(event) => setCustomer(event.target.value)} /></Field> : null}
          </div>
          <Button kind="primary" onClick={() => void sell()} busy={action.busy} disabled={!ready}>Record sale · {ksh(total)}</Button>
        </div>
      ) : <p className="muted small">Tap what the customer is buying.</p>}
      {done ? <p className="message success" role="status">{done}</p> : null}
      <Message message={action.message} />
    </section>
  );
}

/** Online orders paid on delivery: when the money comes in, one tap puts it in the drawer or the till. */
function ToCollectCard(props: { businessId: string; view: Day; onChanged: () => Promise<void> }) {
  const action = useAction();
  const list: ToCollect[] = props.view.full
    ? props.view.sales.filter((sale) => sale.channel === "online" && sale.payment === "on_delivery" && !sale.voided).map((sale) => ({ id: sale.id, orderReference: sale.orderReference, totalMinor: sale.totalMinor, lines: sale.lines }))
    : props.view.toCollect;
  if (!list.length || props.view.closed) return null;
  const settle = (id: string, payment: "cash" | "mpesa") => void action.run(async () => {
    await api("POST", businessPath(props.businessId, `/shop/sales/${id}/settle`), { payment });
    await props.onChanged();
  }, payment === "cash" ? "In the drawer's cash." : "In the till's M-Pesa.");
  return (
    <section className="card stack-tight" data-testid="shop-to-collect">
      <h2>Online orders to be paid on delivery</h2>
      <p className="muted small">When the money comes in, mark how it was paid, so the drawer and the till add up.</p>
      <ul className="shop-collect">
        {list.map((order) => (
          <li key={order.id}>
            <span className="chip">{order.orderReference ?? "Online"}</span>
            <span>{linesText(order.lines, true)}</span>
            <span className="number">{ksh(order.totalMinor)}</span>
            <span className="actions start"><Button small busy={action.busy} onClick={() => settle(order.id, "cash")}>Paid cash</Button><Button small busy={action.busy} onClick={() => settle(order.id, "mpesa")}>Paid M-Pesa</Button></span>
          </li>
        ))}
      </ul>
      <Message message={action.message} />
    </section>
  );
}

function TheirSales(props: { businessId: string; view: Day; onChanged: () => Promise<void> }) {
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const action = useAction();
  const sales = props.view.sales;
  const mine = props.view.full ? null : props.view.mine;
  if (!sales.length) return null;
  return (
    <section className="card stack-tight">
      <h2>{props.view.full ? "Today's sales" : "Your sales today"}</h2>
      {mine ? <p className="shop-summary"><strong>{ksh(mine.totalMinor)}</strong> from {mine.count} sale{mine.count === 1 ? "" : "s"} · cash {ksh(mine.cashMinor)} · M-Pesa {ksh(mine.mpesaMinor)}{mine.creditMinor ? ` · credit ${ksh(mine.creditMinor)}` : ""}</p> : null}
      <ul className="shop-sales">
        {sales.slice(0, 50).map((sale) => (
          <li key={sale.id} className={sale.voided ? "voided" : ""}>
            <span className="muted small">{time(sale.soldAt)}</span>
            <span>{sale.channel === "online" ? <span className="chip shop-online">Online · {sale.orderReference}</span> : null}{linesText(sale.lines, sale.channel === "online" && !sale.soldBy)}{props.view.full && sale.soldByName ? <span className="muted small"> · {sale.soldByName}</span> : null}{sale.voided ? <span className="muted small"> · cancelled: {sale.voidReason}</span> : null}{sale.orderCancelled && !sale.voided ? <span className="shop-bad small"> · order cancelled after the close: reopen the day to take it out</span> : null}</span>
            <span className="number">{ksh(sale.totalMinor)} <span className="chip">{paidChip(sale)}</span></span>
            {sale.channel === "online" && !sale.voided ? <span className="muted small">Cancel it under Orders</span> : !sale.voided && !props.view.closed ? (
              cancelling === sale.id ? (
                <form className="shop-cancel" onSubmit={(event) => {
                  event.preventDefault();
                  void action.run(async () => {
                    await api("POST", businessPath(props.businessId, `/shop/sales/${sale.id}/void`), { reason });
                    setCancelling(null);
                    setReason("");
                    await props.onChanged();
                  }, "Sale cancelled. The owner has been told.");
                }}>
                  <input value={reason} required minLength={3} maxLength={200} placeholder="Why? (wrong cut, customer changed their mind)" onChange={(event) => setReason(event.target.value)} />
                  <Button small kind="danger" type="submit" busy={action.busy}>Cancel sale</Button>
                  <Button small kind="ghost" onClick={() => setCancelling(null)}>Keep</Button>
                </form>
              ) : <Button small kind="ghost" onClick={() => { setCancelling(sale.id); setReason(""); }}>Cancel</Button>
            ) : <span />}
          </li>
        ))}
      </ul>
      <Message message={action.message} />
    </section>
  );
}

function StockAndMoney(props: { businessId: string; day: string; items: Item[]; view: Day; onSaved: () => Promise<void> }) {
  const [move, setMove] = useState({ kind: "received", item: props.items[0]?.id ?? "", quantity: "", cost: "", paidFrom: "owner", supplier: "" });
  const [expense, setExpense] = useState({ category: "", amount: "", paidFrom: "cash", note: "" });
  const action = useAction();
  const itemName = (id: string) => props.items.find((item) => item.id === id)?.name ?? "An item";
  const unitOf = (id: string) => props.items.find((item) => item.id === id)?.unit ?? "";
  const entries = [
    ...props.view.moves.map((entry) => ({ id: entry.id, table: "moves" as const, at: entry.recordedAt, text: `${entry.kind === "received" ? "In" : entry.kind === "waste" ? "Waste" : "Own use"}: ${itemName(entry.stockItemId)} ${amount(entry.quantity)} ${unitOf(entry.stockItemId)}${entry.costMinor ? `, ${ksh(entry.costMinor)}${entry.paidFrom === "cash" ? " from the drawer" : ""}` : ""}${entry.supplier ? ` (${entry.supplier})` : ""}`, by: entry.recordedByName })),
    ...props.view.expenses.map((entry) => ({ id: entry.id, table: "expenses" as const, at: entry.recordedAt, text: `Paid out: ${entry.category} ${ksh(entry.amountMinor)}${entry.paidFrom === "cash" ? " from the drawer" : entry.paidFrom === "mpesa" ? " by M-Pesa" : " by the owner"}${entry.note ? ` (${entry.note})` : ""}`, by: entry.recordedByName })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <details className="card shop-more">
      <summary><h2>Stock in, waste and money out</h2></summary>
      {props.items.length ? (
        <form className="stack-tight" onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            await api("POST", businessPath(props.businessId, `/shop/days/${props.day}/moves`), { kind: move.kind, item_id: move.item, quantity: Number(move.quantity), cost: move.kind === "received" && move.cost ? Number(move.cost) : undefined, paid_from: move.kind === "received" && move.cost ? move.paidFrom : undefined, supplier: move.supplier || undefined });
            setMove({ ...move, quantity: "", cost: "", supplier: "" });
            await props.onSaved();
          }, "Saved.");
        }}>
          <p className="shop-kind">Stock</p>
          <div className="form-row">
            <Field label="What"><select value={move.kind} onChange={(event) => setMove({ ...move, kind: event.target.value })}><option value="received">Delivery in</option><option value="waste">Waste (spoilt, trimmed off)</option><option value="own_use">Own use (staff meal)</option></select></Field>
            <Field label="Item"><select value={move.item} onChange={(event) => setMove({ ...move, item: event.target.value })}>{props.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
            <Field label={`How much (${unitOf(move.item)})`}><input inputMode="decimal" required value={move.quantity} onChange={(event) => setMove({ ...move, quantity: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
          </div>
          {move.kind === "received" ? (
            <div className="form-row">
              <Field label="It cost, in all (KSh)" hint="Keeps your profit right."><input inputMode="decimal" value={move.cost} onChange={(event) => setMove({ ...move, cost: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
              <Field label="Paid from"><select value={move.paidFrom} onChange={(event) => setMove({ ...move, paidFrom: event.target.value })}><option value="owner">The owner</option><option value="cash">Cash from the drawer</option><option value="mpesa">M-Pesa</option><option value="credit">On credit</option></select></Field>
              <Field label="Supplier"><input value={move.supplier} maxLength={80} onChange={(event) => setMove({ ...move, supplier: event.target.value })} /></Field>
            </div>
          ) : null}
          <div className="actions start"><Button type="submit" busy={action.busy}>Save</Button></div>
        </form>
      ) : null}
      <form className="stack-tight" onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          await api("POST", businessPath(props.businessId, `/shop/days/${props.day}/expenses`), { category: expense.category, amount: Number(expense.amount), paid_from: expense.paidFrom, note: expense.note || undefined });
          setExpense({ ...expense, category: "", amount: "", note: "" });
          await props.onSaved();
        }, "Saved.");
      }}>
        <p className="shop-kind">Money out</p>
        <div className="form-row">
          <Field label="For"><input list="shop-expense-kinds" required maxLength={40} value={expense.category} placeholder="Transport" onChange={(event) => setExpense({ ...expense, category: event.target.value })} /></Field>
          <Field label="Amount (KSh)"><input inputMode="decimal" required value={expense.amount} onChange={(event) => setExpense({ ...expense, amount: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
          <Field label="Paid from"><select value={expense.paidFrom} onChange={(event) => setExpense({ ...expense, paidFrom: event.target.value })}><option value="cash">Cash from the drawer</option><option value="mpesa">M-Pesa</option><option value="owner">The owner</option></select></Field>
        </div>
        <datalist id="shop-expense-kinds">{["Transport", "Wages", "Rent", "Charcoal", "Electricity", "Water", "Packaging", "Repairs", "Licences"].map((kind) => <option key={kind} value={kind} />)}</datalist>
        <div className="actions start"><Button type="submit" busy={action.busy}>Save</Button></div>
      </form>
      {entries.length ? (
        <ul className="shop-entries">
          {entries.map((entry) => (
            <li key={entry.id}>
              <span className="muted small">{time(entry.at)}</span>
              <span>{entry.text}{entry.by ? <span className="muted small"> · {entry.by}</span> : null}</span>
              <Button small kind="ghost" onClick={() => void action.run(async () => { await api("DELETE", businessPath(props.businessId, `/shop/${entry.table}/${entry.id}`)); await props.onSaved(); })}>Remove</Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Message message={action.message} />
    </details>
  );
}

function CloseCard(props: { businessId: string; day: string; items: Item[]; view: Day; onClosed: () => Promise<void> }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(props.items.map((item) => [item.id, props.view.counts.closing[item.id] === undefined ? "" : String(props.view.counts.closing[item.id])])));
  const [cash, setCash] = useState("");
  const [till, setTill] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const complete = props.items.every((item) => values[item.id] !== "") && cash !== "";
  const close = () => action.run(async () => {
    await api("POST", businessPath(props.businessId, `/shop/days/${props.day}/close`), {
      counts: props.items.map((item) => ({ item_id: item.id, quantity: Number(values[item.id]) })),
      cash_counted: Number(cash), till_reported: till === "" ? undefined : Number(till), note: note || undefined,
    });
    await props.onClosed();
  });
  return (
    <details className="card shop-more">
      <summary><h2>Close the day</h2></summary>
      <p className="muted small">At closing: weigh or count what's left, then count the cash in the drawer, the float included. The owner gets the day's report.</p>
      <form className="stack-tight" onSubmit={(event) => { event.preventDefault(); if (!confirm) setConfirm(true); else void close(); }}>
        {props.items.length ? (
          <div className="shop-counts">
            {props.items.map((item) => (
              <label key={item.id} className="shop-count">
                <span>{item.name} left</span>
                <span className="shop-input-unit"><input inputMode="decimal" value={values[item.id]} placeholder="0" aria-label={`${item.name} left, in ${item.unit}`} onChange={(event) => { setConfirm(false); setValues({ ...values, [item.id]: event.target.value.replace(/[^0-9.]/g, "") }); }} /><em>{item.unit}</em></span>
              </label>
            ))}
          </div>
        ) : null}
        <div className="form-row">
          <Field label="Cash in the drawer (KSh)" hint="Everything in it, the float too."><input inputMode="decimal" required value={cash} onChange={(event) => { setConfirm(false); setCash(event.target.value.replace(/[^0-9.]/g, "")); }} /></Field>
          <Field label="M-Pesa received today (KSh)" hint="From the till statement, if you can see it."><input inputMode="decimal" value={till} onChange={(event) => { setConfirm(false); setTill(event.target.value.replace(/[^0-9.]/g, "")); }} /></Field>
        </div>
        <Field label="Note for the owner"><input value={note} maxLength={500} placeholder="Power was off from 2 to 4" onChange={(event) => setNote(event.target.value)} /></Field>
        {confirm ? <p className="message">Check the counts once more: once closed, only a manager can reopen the day.</p> : null}
        <div className="actions start"><Button kind="primary" type="submit" busy={action.busy} disabled={!complete}>{confirm ? "Yes, close the day" : "Close the day"}</Button></div>
      </form>
      <Message message={action.message} />
    </details>
  );
}

function ClosedCard(props: { view: Day; manager: boolean }) {
  const view = props.view;
  return (
    <section className="card shop-done">
      <h2>{dayLabel(view.day)} is closed</h2>
      <p className="muted">Closed{view.closedByName ? ` by ${view.closedByName}` : ""}{view.closedAt ? ` at ${time(view.closedAt)}` : ""}. {props.manager ? "The full reckoning is under Today and Report." : "Thank you: the owner has the day's report."}</p>
      {!view.full ? <p className="shop-summary"><strong>{ksh(view.mine.totalMinor)}</strong> from your {view.mine.count} sale{view.mine.count === 1 ? "" : "s"}</p> : null}
    </section>
  );
}

// ── Today: the day as it stands ──

function TodayTab(props: { businessId: string; shop: Extract<Shop, { enabled: true }> }) {
  const [day, setDay] = useState(props.shop.today);
  const loaded = useLoad(() => api<Day>("GET", businessPath(props.businessId, `/shop/days/${day}`)), [props.businessId, day]);
  useEvery(() => { if (day === props.shop.today) void loaded.reload(); }, 30_000, [day]);
  const action = useAction();
  const view = loaded.data;
  return (
    <div className="stack">
      <div className="form-row shop-daypick">
        <Field label="Day"><input type="date" value={day} max={props.shop.today} onChange={(event) => event.target.value && setDay(event.target.value)} /></Field>
        <div className="actions start">
          <Button small kind="ghost" onClick={() => setDay(plusDays(day, -1))}>Previous day</Button>
          {day !== props.shop.today ? <Button small kind="ghost" onClick={() => setDay(plusDays(day, 1))}>Next day</Button> : null}
        </div>
      </div>
      {loaded.error ? <ErrorLine error={loaded.error} /> : null}
      {view && view.full ? (
        <>
          <DayFigures view={view} />
          <StockTable view={view} />
          <PeopleAndKinds view={view} />
          <TheirSales businessId={props.businessId} view={view} onChanged={loaded.reload} />
          {view.note ? <p className="card"><strong>Note from the close:</strong> {view.note}</p> : null}
          {view.closed ? (
            <div className="actions start">
              <Button kind="ghost" busy={action.busy} onClick={() => void action.run(async () => { await api("POST", businessPath(props.businessId, `/shop/days/${day}/reopen`)); await loaded.reload(); }, "Reopened: correct it on the Sell tab, then close it again.")}>Reopen this day</Button>
            </div>
          ) : null}
          <Message message={action.message} />
        </>
      ) : view ? null : <p className="muted">Loading…</p>}
    </div>
  );
}

function DayFigures(props: { view: FullDay }) {
  const r = props.view.reckoning;
  const tone = (minor: number | null) => (minor === null ? "" : minor < 0 ? " bad" : minor > 0 ? " warn" : " good");
  return (
    <div className="shop-figures">
      <div className="shop-figure"><span>Sales</span><strong>{ksh(r.sales.totalMinor)}</strong><em>{r.sales.count} sale{r.sales.count === 1 ? "" : "s"}{r.sales.voided.count ? ` · ${r.sales.voided.count} cancelled` : ""}</em></div>
      <div className={`shop-figure${tone(r.cash.differenceMinor)}`}><span>Cash</span><strong>{ksh(r.cash.expectedMinor)}</strong><em>{r.cash.countedMinor === null ? `expected now (float ${ksh(r.cash.floatMinor)})` : `counted ${ksh(r.cash.countedMinor)}: ${signed(r.cash.differenceMinor)}`}</em></div>
      <div className={`shop-figure${tone(r.mpesa.differenceMinor)}`}><span>M-Pesa</span><strong>{ksh(r.mpesa.expectedMinor)}</strong><em>{r.mpesa.reportedMinor === null ? "recorded sales" : `statement ${ksh(r.mpesa.reportedMinor)}: ${signed(r.mpesa.differenceMinor)}`}</em></div>
      <div className="shop-figure"><span>Credit</span><strong>{ksh(r.sales.byPayment.credit)}</strong><em>to collect</em></div>
      {r.sales.byChannel.online.count ? <div className="shop-figure" data-testid="shop-online-figure"><span>Online orders</span><strong>{ksh(r.sales.byChannel.online.totalMinor)}</strong><em>{[`${r.sales.byChannel.online.count} order${r.sales.byChannel.online.count === 1 ? "" : "s"}`, r.sales.byPayment.online ? `${ksh(r.sales.byPayment.online)} paid online` : "", r.sales.byPayment.on_delivery ? `${ksh(r.sales.byPayment.on_delivery)} to collect` : ""].filter(Boolean).join(" · ")}</em></div> : null}
      {r.items.some((item) => (item.overnight ?? 0) > 0) ? <div className="shop-figure bad" data-testid="shop-overnight"><span>Gone overnight</span><strong>{ksh(r.overnightMinor)}</strong><em>{r.items.filter((item) => (item.overnight ?? 0) > 0).map((item) => `${item.name} ${amount(item.overnight)} ${item.unit}`).join(", ")} less this morning than {props.view.lastNight?.counted ? "last night's count" : "the book expected"}</em></div> : null}
      <div className={`shop-figure${r.unrecordedMinor > 0 ? " bad" : props.view.closed ? " good" : ""}`}><span>Stock without a sale</span><strong>{props.view.closed ? ksh(r.unrecordedMinor) : "—"}</strong><em>{props.view.closed ? "at selling price" : "known at the evening count"}</em></div>
    </div>
  );
}

function StockTable(props: { view: FullDay }) {
  const rows = props.view.reckoning.items;
  if (!rows.length) return null;
  return (
    <section className="stack-tight">
      <h2>Stock</h2>
      <div className="table-scroll">
        <table className="table">
          <thead><tr><th>Item</th><th className="number" title={props.view.lastNight ? `End of ${dayLabel(props.view.lastNight.day)}${props.view.lastNight.counted ? ", counted" : ", expected (not closed)"}` : undefined}>Last night</th><th className="number">Morning</th><th className="number">In</th><th className="number">Waste</th><th className="number">Sold</th><th className="number">Should be left</th><th className="number">Counted</th><th className="number">Without a sale</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{row.name} <span className="muted small">{row.unit}</span>{row.low ? <span className="chip warn">Low</span> : null}</td>
                <td className="number">{amount(row.lastNight)}</td>
                <td className="number">{row.opening === null ? <span className="chip warn">Not counted</span> : amount(row.opening)}{(row.overnight ?? 0) > 0 ? <span className="shop-bad small block">{amount(row.overnight)} gone overnight</span> : null}</td>
                <td className="number">{amount(row.received)}</td>
                <td className="number">{amount(row.waste + row.ownUse)}</td>
                <td className="number">{amount(row.sold)}</td>
                <td className="number">{amount(row.expected)}</td>
                <td className="number">{amount(row.closing)}</td>
                <td className={`number${(row.unrecorded ?? 0) > 0 ? " shop-bad" : ""}`}>{row.unrecorded === null ? "—" : `${amount(row.unrecorded)}${row.unrecordedMinor ? ` · ${ksh(row.unrecordedMinor)}` : ""}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PeopleAndKinds(props: { view: FullDay }) {
  const r = props.view.reckoning;
  const people = Object.entries(r.sales.byPerson);
  const kinds = Object.entries(r.sales.byKind);
  if (!people.length) return null;
  return (
    <div className="shop-pair">
      <section className="card stack-tight">
        <h2>By attendant</h2>
        <ul className="shop-list">{people.map(([id, sold]) => <li key={id}><span>{id === "online" ? "Online orders" : props.view.people[id] ?? "Someone who left"}</span><span className="number">{sold.count} · {ksh(sold.totalMinor)}</span></li>)}</ul>
      </section>
      <section className="card stack-tight">
        <h2>By way of selling</h2>
        <ul className="shop-list">{kinds.map(([kind, minor]) => <li key={kind}><span>{kindLabel(kind)}</span><span className="number">{ksh(minor)}</span></li>)}</ul>
        {r.sales.priceChanged ? <p className="muted small">{r.sales.priceChanged} line{r.sales.priceChanged === 1 ? "" : "s"} sold at an agreed price.</p> : null}
      </section>
    </div>
  );
}

// ── Report: profit and shortages ──

function ReportTab(props: { businessId: string; today: string }) {
  const [range, setRange] = useState<"7" | "30" | "month">("7");
  const from = range === "month" ? `${props.today.slice(0, 8)}01` : plusDays(props.today, range === "7" ? -6 : -29);
  const report = useLoad(() => api<Period>("GET", businessPath(props.businessId, `/shop/period?from=${from}&to=${props.today}`)), [props.businessId, from]);
  const data = report.data;
  return (
    <div className="stack">
      <div className="segmented" role="radiogroup" aria-label="Period">
        {([["7", "Last 7 days"], ["30", "Last 30 days"], ["month", "This month"]] as const).map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={range === id} className={range === id ? "on" : ""} onClick={() => setRange(id)}>{label}</button>)}
      </div>
      {report.error ? <ErrorLine error={report.error} /> : null}
      {data ? (
        data.days === 0 ? <Empty title="Nothing recorded in these days" icon="ledger">Days appear here once the counter records them.</Empty> : (
          <>
            <div className="shop-figures">
              <div className="shop-figure"><span>Sales</span><strong>{ksh(data.salesMinor)}</strong><em>{data.days} day{data.days === 1 ? "" : "s"} · {data.closedDays} closed</em></div>
              <div className="shop-figure"><span>Cost of stock sold</span><strong>{ksh(data.costMinor)}</strong><em>bought {ksh(data.boughtMinor)}</em></div>
              <div className="shop-figure"><span>Expenses and waste</span><strong>{ksh(data.expensesMinor + data.wasteMinor)}</strong><em>waste {ksh(data.wasteMinor)}</em></div>
              <div className={`shop-figure ${data.netMinor < 0 ? "bad" : "good"}`}><span>{data.netMinor < 0 ? "Loss" : "Profit"}</span><strong>{ksh(Math.abs(data.netMinor))}</strong><em>gross {ksh(data.grossMinor)}</em></div>
              {data.closedDays ? (
                <div className={`shop-figure${data.cashShortMinor + data.unrecordedMinor + data.overnightMinor > 0 ? " bad" : " good"}`}><span>To explain</span><strong>{ksh(data.cashShortMinor + data.unrecordedMinor + data.overnightMinor)}</strong><em>cash short {ksh(data.cashShortMinor)} · stock {ksh(data.unrecordedMinor)}{data.overnightMinor ? ` · overnight ${ksh(data.overnightMinor)}` : ""}</em></div>
              ) : <div className="shop-figure"><span>To explain</span><strong>—</strong><em>known once a day is closed</em></div>}
            </div>
            {data.missingCost.length ? <p className="message">Profit leaves out {data.missingCost.join(", ")}: add what {data.missingCost.length === 1 ? "it costs" : "they cost"} under Set up, or record deliveries with their cost.</p> : null}
            <section className="stack-tight">
              <h2>Per item</h2>
              <div className="table-scroll">
                <table className="table">
                  <thead><tr><th>Item</th><th className="number">Left the shop</th><th className="number">Sales</th><th className="number">Cost</th><th className="number">Profit</th><th className="number">Per unit</th></tr></thead>
                  <tbody>{data.items.filter((item) => item.out || item.salesMinor || item.bought).map((item) => (
                    <tr key={item.id}><td>{item.name}</td><td className="number">{amount(item.out)} {item.unit}</td><td className="number">{ksh(item.salesMinor)}</td><td className="number">{ksh(item.costMinor)}</td><td className={`number${(item.grossMinor ?? 0) < 0 ? " shop-bad" : ""}`}>{ksh(item.grossMinor)}</td><td className="number">{item.perUnitMinor === null ? "—" : `${ksh(item.perUnitMinor)} / ${item.unit}`}</td></tr>
                  ))}</tbody>
                </table>
              </div>
              {data.serviceSalesMinor ? <p className="muted small">Services (no stock): {ksh(data.serviceSalesMinor)}.</p> : null}
            </section>
            <div className="shop-pair">
              <section className="card stack-tight">
                <h2>Expenses</h2>
                {Object.keys(data.expensesByCategory).length ? <ul className="shop-list">{Object.entries(data.expensesByCategory).sort((a, b) => b[1] - a[1]).map(([category, minor]) => <li key={category}><span>{category}</span><span className="number">{ksh(minor)}</span></li>)}</ul> : <p className="muted small">None recorded.</p>}
              </section>
              <section className="card stack-tight">
                <h2>Attendants</h2>
                <ul className="shop-list">{Object.entries(data.byPerson).map(([id, person]) => <li key={id}><span>{person.name}</span><span className="number">{ksh(person.totalMinor)}{person.shortMinor ? <span className="shop-bad"> · short {ksh(person.shortMinor)}</span> : null}</span></li>)}</ul>
                <p className="muted small">A day's cash shortage goes to whoever closed it: they counted the drawer.</p>
              </section>
            </div>
            <section className="stack-tight">
              <h2>Day by day</h2>
              <div className="table-scroll">
                <table className="table">
                  <thead><tr><th>Day</th><th className="number">Sales</th><th className="number">Online</th><th className="number">Cash</th><th className="number">M-Pesa</th><th className="number">Credit</th><th className="number">Paid out</th><th className="number">Cash check</th><th className="number">Stock without a sale</th><th className="number">Gone overnight</th></tr></thead>
                  <tbody>{data.daily.slice().reverse().map((row) => (
                    <tr key={row.day}><td>{dayLabel(row.day)}{row.closed ? "" : <span className="chip warn">Open</span>}{row.closedByName ? <span className="muted small"> · {row.closedByName}</span> : null}</td><td className="number">{ksh(row.salesMinor)}</td><td className="number">{row.onlineMinor ? ksh(row.onlineMinor) : "—"}</td><td className="number">{ksh(row.cashMinor)}</td><td className="number">{ksh(row.mpesaMinor)}</td><td className="number">{ksh(row.creditMinor)}</td><td className="number">{ksh(row.expensesMinor)}</td><td className={`number${(row.cashDifferenceMinor ?? 0) < 0 ? " shop-bad" : ""}`}>{signed(row.cashDifferenceMinor)}</td><td className={`number${row.unrecordedMinor > 0 ? " shop-bad" : ""}`}>{row.closed ? ksh(row.unrecordedMinor) : "—"}</td><td className={`number${row.overnightMinor > 0 ? " shop-bad" : ""}`}>{row.overnightMinor ? ksh(row.overnightMinor) : "—"}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          </>
        )
      ) : report.error ? null : <p className="muted">Working it out…</p>}
    </div>
  );
}

// ── Set up: what the shop holds and sells ──

type Draft = { key: string; id?: string; stockItemId: string | null; itemKey?: string; name: string; kind: string; unit: string; price: string; uses: string; priceOpen: boolean; active: boolean; priceItemId?: string | null };
const STARTERS: Record<string, { label: string; items: Array<{ name: string; unit: string }>; options: Array<{ item: string | null; name: string; kind: string; unit: string; uses?: number; priceOpen?: boolean }> }> = {
  butchery: {
    label: "A butchery",
    items: [{ name: "Beef", unit: "kg" }, { name: "Goat", unit: "kg" }, { name: "Chicken", unit: "piece" }],
    options: [
      { item: "Beef", name: "Beef", kind: "retail", unit: "kg" }, { item: "Beef", name: "Beef wholesale", kind: "wholesale", unit: "kg", priceOpen: true }, { item: "Beef", name: "Beef fry plate", kind: "cooked", unit: "plate", uses: 0.25 },
      { item: "Goat", name: "Goat", kind: "retail", unit: "kg" }, { item: "Goat", name: "Goat wholesale", kind: "wholesale", unit: "kg", priceOpen: true },
      { item: "Chicken", name: "Chicken", kind: "retail", unit: "piece" },
    ],
  },
  glass: {
    label: "A glass shop",
    items: [{ name: "4mm clear glass", unit: "sq ft" }, { name: "5mm clear glass", unit: "sq ft" }, { name: "Mirror", unit: "sq ft" }],
    options: [
      { item: "4mm clear glass", name: "4mm cut to size", kind: "retail", unit: "sq ft" }, { item: "5mm clear glass", name: "5mm cut to size", kind: "retail", unit: "sq ft" }, { item: "Mirror", name: "Mirror cut to size", kind: "retail", unit: "sq ft" },
      { item: "4mm clear glass", name: "4mm for contractors", kind: "wholesale", unit: "sq ft", priceOpen: true },
      { item: null, name: "Fitting", kind: "service", unit: "job", priceOpen: true }, { item: null, name: "Delivery", kind: "service", unit: "trip", priceOpen: true },
    ],
  },
};

function SetupTab(props: { businessId: string; shop: Extract<Shop, { enabled: true }>; reload: () => Promise<void> }) {
  const { shop } = props;
  const action = useAction();
  const [float, setFloat] = useState(String(shop.opening_float_minor / 100));
  const [remindAt, setRemindAt] = useState(shop.remind_at ?? "21:00");
  const [newItem, setNewItem] = useState({ name: "", unit: "kg", cost: "", low: "" });
  const [starter, setStarter] = useState<string | null>(null);
  const save = (fn: () => Promise<unknown>, done = "Saved.") => action.run(async () => { await fn(); await props.reload(); }, done);

  const applyStarter = (id: string) => save(async () => {
    const plan = STARTERS[id];
    const made: Record<string, string> = Object.fromEntries(shop.items.map((item) => [item.name.toLowerCase(), item.id]));
    for (const item of plan.items) {
      if (made[item.name.toLowerCase()]) continue;
      const created = await api<{ id: string }>("POST", businessPath(props.businessId, "/shop/items"), { name: item.name, unit: item.unit, position: Object.keys(made).length });
      made[item.name.toLowerCase()] = created.id;
    }
    const have = new Set(shop.options.map((option) => option.name.toLowerCase()));
    for (const option of plan.options) {
      if (have.has(option.name.toLowerCase())) continue;
      // Off until its price is set, so nothing sells at 0.
      await api("POST", businessPath(props.businessId, "/shop/options"), { name: option.name, kind: option.kind, unit: option.unit, price: 0, uses: option.uses ?? 1, price_open: option.priceOpen ?? false, stock_item_id: option.item ? made[option.item.toLowerCase()] : null, active: false });
    }
    setStarter(null);
  }, "Added. Set each price, then turn it on.");

  return (
    <div className="stack">
      {!shop.items.length && !shop.options.length ? (
        <section className="card stack-tight">
          <h2>Start from</h2>
          <p className="muted small">A starting list you then price and change. Or add your own below.</p>
          <div className="actions start">
            {Object.entries(STARTERS).map(([id, plan]) => <Button key={id} kind={starter === id ? "primary" : "secondary"} onClick={() => (starter === id ? void applyStarter(id) : setStarter(id))}>{starter === id ? `Add ${plan.label.toLowerCase()}'s list` : plan.label}</Button>)}
          </div>
        </section>
      ) : null}
      <section className="card stack-tight">
        <h2>Cash float and closing time</h2>
        <p className="muted small">The float is the cash left in the drawer each morning for change; the evening count expects it back. If the day isn't closed by the reminder time, you're told and whoever sold today is reminded on WhatsApp.</p>
        <form className="form-row" onSubmit={(event) => { event.preventDefault(); void save(() => api("PATCH", businessPath(props.businessId, "/shop"), { opening_float: Number(float), remind_at: remindAt })); }}>
          <Field label="Float (KSh)"><input inputMode="decimal" value={float} onChange={(event) => setFloat(event.target.value.replace(/[^0-9.]/g, ""))} /></Field>
          <Field label="Remind if not closed by"><input type="time" required value={remindAt} onChange={(event) => setRemindAt(event.target.value)} /></Field>
          <div className="actions start"><Button type="submit" busy={action.busy}>Save</Button></div>
        </form>
      </section>
      <section className="stack-tight">
        <h2>What the shop holds</h2>
        <p className="muted small">What you count morning and evening: beef in kilos, glass in square feet. Its cost is what one unit costs you; a delivery recorded with its cost updates it.</p>
        {shop.items.map((item) => <ItemCard key={item.id} businessId={props.businessId} item={item} options={shop.options.filter((option) => option.stockItemId === item.id)} save={save} />)}
        <form className="card stack-tight" onSubmit={(event) => {
          event.preventDefault();
          void save(async () => {
            await api("POST", businessPath(props.businessId, "/shop/items"), { name: newItem.name, unit: newItem.unit, cost: newItem.cost || undefined, low_level: newItem.low || undefined, position: shop.items.length });
            setNewItem({ name: "", unit: newItem.unit, cost: "", low: "" });
          }, "Added. Now add the ways it sells.");
        }}>
          <h3>Add an item</h3>
          <div className="form-row">
            <Field label="Name"><input required maxLength={80} value={newItem.name} placeholder="Beef" onChange={(event) => setNewItem({ ...newItem, name: event.target.value })} /></Field>
            <Field label="Counted in"><input required maxLength={16} list="shop-units" value={newItem.unit} onChange={(event) => setNewItem({ ...newItem, unit: event.target.value })} /></Field>
            <Field label="Cost per unit (KSh)"><input inputMode="decimal" value={newItem.cost} onChange={(event) => setNewItem({ ...newItem, cost: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
            <Field label="Warn when below"><input inputMode="decimal" value={newItem.low} onChange={(event) => setNewItem({ ...newItem, low: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
          </div>
          <datalist id="shop-units">{["kg", "piece", "plate", "sq ft", "sheet", "litre", "crate", "bag"].map((unit) => <option key={unit} value={unit} />)}</datalist>
          <div className="actions start"><Button type="submit" busy={action.busy}>Add item</Button></div>
        </form>
      </section>
      <section className="stack-tight">
        <h2>Services</h2>
        <p className="muted small">Sold without stock: cutting, fitting, delivery.</p>
        <OptionsEditor businessId={props.businessId} item={null} options={shop.options.filter((option) => option.stockItemId === null)} save={save} />
      </section>
      <Message message={action.message} />
    </div>
  );
}

function ItemCard(props: { businessId: string; item: Item; options: Option[]; save: (fn: () => Promise<unknown>, done?: string) => Promise<unknown> }) {
  const { item } = props;
  const [edit, setEdit] = useState({ name: item.name, unit: item.unit, cost: item.costMinor === null ? "" : String(item.costMinor / 100), low: item.lowLevel === null ? "" : String(item.lowLevel) });
  return (
    <section className={`card stack-tight${item.active ? "" : " shop-off"}`}>
      <form className="form-row" onSubmit={(event) => { event.preventDefault(); void props.save(() => api("PATCH", businessPath(props.businessId, `/shop/items/${item.id}`), { name: edit.name, unit: edit.unit, cost: edit.cost === "" ? null : edit.cost, low_level: edit.low === "" ? null : edit.low })); }}>
        <Field label="Item"><input required maxLength={80} value={edit.name} onChange={(event) => setEdit({ ...edit, name: event.target.value })} /></Field>
        <Field label="Counted in"><input required maxLength={16} list="shop-units" value={edit.unit} onChange={(event) => setEdit({ ...edit, unit: event.target.value })} /></Field>
        <Field label="Cost per unit (KSh)"><input inputMode="decimal" value={edit.cost} onChange={(event) => setEdit({ ...edit, cost: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
        <Field label="Warn when below"><input inputMode="decimal" value={edit.low} onChange={(event) => setEdit({ ...edit, low: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
        <div className="actions start">
          <Button small type="submit">Save</Button>
          <Toggle label="Counted" checked={item.active} onChange={(active) => void props.save(() => api("PATCH", businessPath(props.businessId, `/shop/items/${item.id}`), { active }))} />
        </div>
      </form>
      <OptionsEditor businessId={props.businessId} item={item} options={props.options} save={props.save} />
    </section>
  );
}

function OptionsEditor(props: { businessId: string; item: Item | null; options: Option[]; save: (fn: () => Promise<unknown>, done?: string) => Promise<unknown> }) {
  const blank = (): Draft => ({ key: ref(), stockItemId: props.item?.id ?? null, name: props.item ? `${props.item.name}` : "", kind: props.item ? "retail" : "service", unit: props.item?.unit ?? "job", price: "", uses: "1", priceOpen: !props.item, active: true });
  const [adding, setAdding] = useState<Draft | null>(null);
  return (
    <div className="stack-tight">
      {props.options.length ? (
        <ul className="shop-options">
          {props.options.map((option) => <OptionRow key={option.id} businessId={props.businessId} item={props.item} option={option} save={props.save} />)}
        </ul>
      ) : null}
      {adding ? (
        <OptionForm businessId={props.businessId} draft={adding} item={props.item} onCancel={() => setAdding(null)} onSave={(draft) => props.save(async () => {
          await api("POST", businessPath(props.businessId, "/shop/options"), { stock_item_id: draft.stockItemId, name: draft.name, kind: draft.kind, unit: draft.unit, price: Number(draft.price || 0), uses: Number(draft.uses || 1), price_open: draft.priceOpen, active: draft.active, price_item_id: draft.priceItemId ?? null });
          setAdding(null);
        })} />
      ) : <div><Button small kind="ghost" onClick={() => setAdding(blank())}>+ {props.item ? `A way to sell ${props.item.name}` : "A service"}</Button></div>}
    </div>
  );
}

function OptionRow(props: { businessId: string; item: Item | null; option: Option; save: (fn: () => Promise<unknown>, done?: string) => Promise<unknown> }) {
  const { option } = props;
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <li>
        <OptionForm businessId={props.businessId} draft={{ key: option.id, id: option.id, stockItemId: option.stockItemId, name: option.name, kind: option.kind, unit: option.unit, price: String(option.priceMinor / 100), uses: String(option.uses), priceOpen: option.priceOpen, active: option.active, priceItemId: option.priceItemId }} item={props.item} onCancel={() => setEditing(false)} onSave={(draft) => props.save(async () => {
          await api("PATCH", businessPath(props.businessId, `/shop/options/${option.id}`), { name: draft.name, kind: draft.kind, unit: draft.unit, price: Number(draft.price || 0), uses: Number(draft.uses || 1), price_open: draft.priceOpen, active: draft.active, price_item_id: draft.priceItemId ?? null });
          setEditing(false);
        })} />
      </li>
    );
  }
  return (
    <li className={option.active ? "" : "shop-off"}>
      <span><strong>{option.name}</strong> <span className="chip">{kindLabel(option.kind)}</span>{option.active ? null : <span className="chip warn">Off</span>}</span>
      <span className="muted small">{option.priceItemId ? <span className="chip shop-online">Sold online</span> : null}{option.priceOpen ? `Price agreed at the counter${option.priceMinor ? ` (from ${ksh(option.priceMinor)})` : ""}` : `${ksh(option.priceMinor)} per ${option.unit}`}{props.item && option.uses !== 1 ? ` · uses ${amount(option.uses)} ${props.item.unit} each` : ""}</span>
      <Button small kind="ghost" onClick={() => setEditing(true)}>Change</Button>
    </li>
  );
}

function OptionForm(props: { businessId: string; draft: Draft; item: Item | null; onSave: (draft: Draft) => Promise<unknown>; onCancel: () => void }) {
  const [draft, setDraft] = useState(props.draft);
  // The online menu, to link this to what customers order from Zaina.
  const menu = useLoad(() => api<{ items: OnlineItem[] }>("GET", businessPath(props.businessId, "/price-list")).then((body) => body.items).catch(() => [] as OnlineItem[]), [props.businessId]).data ?? [];
  const sameUnit = props.item && draft.unit.trim().toLowerCase() === props.item.unit.toLowerCase();
  return (
    <form className="shop-option-form stack-tight" onSubmit={(event) => { event.preventDefault(); void props.onSave(draft); }}>
      <div className="form-row">
        <Field label="Name on the till"><input required maxLength={80} value={draft.name} placeholder="Beef wholesale" onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></Field>
        <Field label="Kind"><input required maxLength={24} list="shop-kinds" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value })} /></Field>
        <Field label="Sold by"><input required maxLength={16} list="shop-units" value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value, uses: props.item && event.target.value.trim().toLowerCase() === props.item.unit.toLowerCase() ? "1" : draft.uses })} /></Field>
        <Field label={`Price per ${draft.unit || "unit"} (KSh)`}><input inputMode="decimal" required={!draft.priceOpen} value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value.replace(/[^0-9.]/g, "") })} /></Field>
        {props.item && !sameUnit ? <Field label={`${props.item.unit} used per ${draft.unit || "unit"}`} hint={`A quarter-kilo plate: 0.25.`}><input inputMode="decimal" required value={draft.uses} onChange={(event) => setDraft({ ...draft, uses: event.target.value.replace(/[^0-9.]/g, "") })} /></Field> : null}
      </div>
      {menu.length ? (
        <Field label="Sold online as" hint="An online order of it comes into the book as this, and takes its stock.">
          <select value={draft.priceItemId ?? ""} onChange={(event) => setDraft({ ...draft, priceItemId: event.target.value || null })}>
            <option value="">Not sold online</option>
            {menu.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} · {entry.price_display}{entry.status === "hidden" ? " (hidden)" : ""}</option>)}
          </select>
        </Field>
      ) : null}
      <datalist id="shop-kinds">{["retail", "wholesale", "cooked", "service"].map((kind) => <option key={kind} value={kind} />)}</datalist>
      <div className="form-row">
        <Toggle label="Price agreed at the counter (wholesale, contractors)" checked={draft.priceOpen} onChange={(priceOpen) => setDraft({ ...draft, priceOpen })} />
        <Toggle label="On the till" checked={draft.active} onChange={(active) => setDraft({ ...draft, active })} />
      </div>
      <div className="actions start"><Button small kind="primary" type="submit">Save</Button><Button small kind="ghost" onClick={props.onCancel}>Cancel</Button></div>
    </form>
  );
}
