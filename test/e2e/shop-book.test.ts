// The shop book end to end (src/shop): off until Bila Matata turns it on;
// attendants record and count blind; managers see the reckoning; one
// business never reaches another's book.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { apiFor, eventually, PASSWORD, startPlatform, type Api, type Platform } from "./harness.ts";

const PORT = 5141;
const BASE = `http://127.0.0.1:${PORT}`;
let platform: Platform;
let api: Api;
const tokens: Record<string, string> = {};
const shop = (path = "") => `/v1/staff/businesses/butcher/shop${path}`;
let today = "";
const ids: Record<string, string> = {};

async function login(email: string) {
  const response = await api("POST", "/v1/staff/login", { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.token as string;
}

before(async () => {
  platform = await startPlatform({ port: PORT, env: { PUBLIC_BASE_URL: BASE, RESEND_API_KEY: "re_scripted", ALERT_FROM_EMAIL: "alerts@example.com" } });
  api = apiFor(platform.base);
  platform.cli("create-staff.ts", ["--email", "ops@example.com", "--name", "Ops", "--platform-admin"], { STAFF_PASSWORD: PASSWORD });
  tokens.ops = await login("ops@example.com");
  for (const [id, name] of [["butcher", "Kamau Butchery"], ["rival", "Rival Meats"]]) {
    const created = await api("POST", "/v1/platform/businesses", { id, name, tier: "full", business_type: "general", owner: { email: `${id}@example.com`, name: `Owner ${name}`, password: PASSWORD } }, tokens.ops);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    tokens[id] = await login(`${id}@example.com`);
  }
  for (const [email, name] of [["wanjiku@example.com", "Wanjiku"], ["otieno@example.com", "Otieno"]]) {
    assert.equal((await api("POST", "/v1/staff/businesses/butcher/members", { email, name, password: PASSWORD, role: "agent" }, tokens.butcher)).status, 201);
  }
  tokens.wanjiku = await login("wanjiku@example.com");
  tokens.otieno = await login("otieno@example.com");
});

after(async () => {
  await platform?.stop();
});

test("off until a business needs it: its manager or owner switches it on; Bila Matata can too", async () => {
  assert.deepEqual((await api("GET", shop(), undefined, tokens.butcher)).body, { enabled: false });
  assert.equal((await api("POST", shop("/items"), { name: "Beef", unit: "kg" }, tokens.butcher)).status, 404);
  // Offered first to a shop (its trade, from setup); never switched on by itself.
  assert.deepEqual((await api("GET", shop("/status"), undefined, tokens.butcher)).body, { enabled: false, usual: false });
  assert.equal((await api("PUT", "/v1/staff/businesses/butcher/interview", { industry: "shop", answers: {} }, tokens.butcher)).status, 200);
  assert.deepEqual((await api("GET", shop("/status"), undefined, tokens.butcher)).body, { enabled: false, usual: true });
  // An attendant can't switch it, nor the platform's own switch.
  assert.equal((await api("PUT", shop("/status"), { enabled: true }, tokens.wanjiku)).status, 403);
  assert.equal((await api("PATCH", "/v1/platform/businesses/butcher/shop-book", { enabled: true }, tokens.butcher)).status, 403);
  assert.deepEqual((await api("PUT", shop("/status"), { enabled: true }, tokens.butcher)).body, { enabled: true });
  assert.equal((await api("PATCH", "/v1/platform/businesses/butcher/shop-book", { enabled: true }, tokens.ops)).status, 200);
  // Another business is untouched, and can't switch this one.
  assert.equal((await api("GET", "/v1/staff/businesses/rival/shop", undefined, tokens.rival)).body.enabled, false);
  assert.equal((await api("PUT", shop("/status"), { enabled: false }, tokens.rival)).status, 404);
});

test("managers set what the shop holds and the ways it sells; attendants can't", async () => {
  assert.equal((await api("POST", shop("/items"), { name: "Beef", unit: "kg" }, tokens.wanjiku)).status, 403);
  for (const [name, cost] of [["Beef", 550], ["Goat", null]] as const) {
    const created = await api("POST", shop("/items"), { name, unit: "kg", cost, low_level: 5 }, tokens.butcher);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    ids[name] = created.body.id;
  }
  const options = [
    { key: "retail", name: "Beef", kind: "retail", unit: "kg", price: 750, stock_item_id: ids.Beef },
    { key: "wholesale", name: "Beef wholesale", kind: "wholesale", unit: "kg", price: 680, stock_item_id: ids.Beef, price_open: true },
    { key: "fry", name: "Beef fry plate", kind: "cooked", unit: "plate", price: 350, stock_item_id: ids.Beef, uses: 0.25 },
    { key: "goat", name: "Goat", kind: "retail", unit: "kg", price: 850, stock_item_id: ids.Goat },
  ];
  for (const { key, ...option } of options) {
    const created = await api("POST", shop("/options"), option, tokens.butcher);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    ids[key] = created.body.id;
  }
  // Another business's item can't be sold here.
  const theirs = await api("POST", "/v1/staff/businesses/rival/shop/items", { name: "Pork", unit: "kg" }, tokens.rival);
  assert.equal(theirs.status, 404);
  assert.equal((await api("PATCH", shop(), { opening_float: 20_000 }, tokens.butcher)).status, 200);
  const book = await api("GET", shop(), undefined, tokens.wanjiku);
  assert.equal(book.body.enabled, true);
  assert.equal(book.body.items.length, 2);
  today = book.body.today;
});

test("the counter's day: morning count, sales, deliveries, waste and expenses", async () => {
  const counted = await api("PUT", shop(`/days/${today}/counts`), { kind: "opening", counts: [{ item_id: ids.Beef, quantity: 42 }, { item_id: ids.Goat, quantity: 18 }] }, tokens.wanjiku);
  assert.equal(counted.status, 200, JSON.stringify(counted.body));
  const sell = (token: string, body: Record<string, unknown>) => api("POST", shop(`/days/${today}/sales`), body, token);
  // 20 kg retail, cash.
  const first = await sell(tokens.wanjiku, { client_ref: "till-0001-aaaa", payment: "cash", lines: [{ option_id: ids.retail, quantity: 20 }] });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.total_minor, 1_500_000);
  // The same sale sent again (a dropped connection) is counted once.
  const again = await sell(tokens.wanjiku, { client_ref: "till-0001-aaaa", payment: "cash", lines: [{ option_id: ids.retail, quantity: 20 }] });
  assert.equal(again.status, 200);
  assert.equal(again.body.id, first.body.id);
  // Wholesale at an agreed price, on M-Pesa with its code.
  assert.equal((await sell(tokens.otieno, { payment: "mpesa", mpesa_code: "slk4h7xq2p", lines: [{ option_id: ids.wholesale, quantity: 30, unit_price: 660 }] })).status, 201);
  // One M-Pesa payment pays for one sale.
  const reused = await sell(tokens.wanjiku, { payment: "mpesa", mpesa_code: "SLK4H7XQ2P", lines: [{ option_id: ids.goat, quantity: 1 }] });
  assert.equal(reused.status, 409);
  assert.equal(reused.body.error, "mpesa_code_used");
  // A set price can't be changed at the counter.
  assert.equal((await sell(tokens.wanjiku, { payment: "cash", lines: [{ option_id: ids.retail, quantity: 1, unit_price: 500 }] })).body.error, "price_fixed");
  // Cooked: each plate uses a quarter kilo of beef.
  assert.equal((await sell(tokens.wanjiku, { payment: "mpesa", lines: [{ option_id: ids.fry, quantity: 8 }] })).status, 201);
  // Credit needs a name.
  assert.equal((await sell(tokens.otieno, { payment: "credit", lines: [{ option_id: ids.goat, quantity: 12 }] })).body.error, "customer_required");
  assert.equal((await sell(tokens.otieno, { payment: "credit", customer: "Hotel Baraka", lines: [{ option_id: ids.goat, quantity: 12 }] })).status, 201);
  // By the money asked for.
  const byMoney = await sell(tokens.otieno, { payment: "cash", lines: [{ option_id: ids.retail, amount: 375 }] });
  assert.equal(byMoney.body.total_minor, 37_500);
  // Cancelled: only by who sold it (or a manager), with a reason; the owner hears.
  assert.equal((await api("POST", shop(`/sales/${byMoney.body.id}/void`), { reason: "Wrong cut" }, tokens.wanjiku)).status, 403);
  assert.equal((await api("POST", shop(`/sales/${byMoney.body.id}/void`), {}, tokens.otieno)).status, 400);
  assert.equal((await api("POST", shop(`/sales/${byMoney.body.id}/void`), { reason: "Wrong cut" }, tokens.otieno)).status, 200);
  await eventually(() => platform.log("emails").find((email: { subject: string; text: string }) => /A sale was cancelled/.test(email.subject) && email.text.includes("Wrong cut")), "the owner hears of a cancelled sale");
  // After the first sale, the morning count is a manager's to change.
  assert.equal((await api("PUT", shop(`/days/${today}/counts`), { kind: "opening", counts: [{ item_id: ids.Beef, quantity: 50 }] }, tokens.wanjiku)).body.error, "opening_locked");
  // Stock in (paid from the drawer), waste, and money out.
  assert.equal((await api("POST", shop(`/days/${today}/moves`), { kind: "received", item_id: ids.Beef, quantity: 30, cost: 16_500, paid_from: "cash", supplier: "Kiamaiko" }, tokens.wanjiku)).status, 201);
  assert.equal((await api("POST", shop(`/days/${today}/moves`), { kind: "waste", item_id: ids.Beef, quantity: 1.5 }, tokens.wanjiku)).status, 201);
  assert.equal((await api("POST", shop(`/days/${today}/expenses`), { category: "Charcoal", amount: 500, paid_from: "cash" }, tokens.wanjiku)).status, 201);
});

test("attendants count blind: their own sales, never what the book expects", async () => {
  const mine = await api("GET", shop(`/days/${today}`), undefined, tokens.wanjiku);
  assert.equal(mine.body.full, false);
  assert.equal(mine.body.reckoning, undefined);
  assert.ok(mine.body.sales.every((sale: { soldByName: string }) => sale.soldByName === "Wanjiku"));
  assert.equal(mine.body.mine.totalMinor, 1_500_000 + 280_000);
  const full = await api("GET", shop(`/days/${today}`), undefined, tokens.butcher);
  assert.equal(full.body.full, true);
  // 20,000 float + 15,000 cash − 16,500 delivery − 500 charcoal.
  assert.equal(full.body.reckoning.cash.expectedMinor, 1_800_000);
  // 20 + 30 + 8 × 0.25 kg of beef sold.
  assert.equal(full.body.reckoning.items.find((item: { id: string }) => item.id === ids.Beef).sold, 52);
  // Another business gets nothing, not even that it exists.
  assert.equal((await api("GET", shop(`/days/${today}`), undefined, tokens.rival)).status, 404);
  assert.equal((await api("GET", shop("/period"), undefined, tokens.wanjiku)).status, 403);
});

test("the evening close: every item counted, the cash counted, the owner told what's short", async () => {
  const notAll = await api("POST", shop(`/days/${today}/close`), { counts: [{ item_id: ids.Beef, quantity: 12.5 }], cash_counted: 17_700 }, tokens.wanjiku);
  assert.equal(notAll.body.error, "counts_missing");
  const closed = await api("POST", shop(`/days/${today}/close`), { counts: [{ item_id: ids.Beef, quantity: 12.5 }, { item_id: ids.Goat, quantity: 6 }], cash_counted: 17_700, till_reported: 22_600 }, tokens.wanjiku);
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.closed, true);
  assert.equal(closed.body.reckoning, undefined);
  const alert = await eventually(() => platform.log("emails").find((email: { subject: string; text: string }) => /Shop book closed/.test(email.subject)), "the owner's closing report");
  // 6 kg of beef gone without a sale (KSh 4,500), cash 300 short.
  assert.match(alert.text, /Cash short KSh 300/);
  assert.match(alert.text, /Beef 6 kg \(KSh 4,500\)/);
  assert.match(alert.text, /Closed by Wanjiku/);
  // Closed is closed: nothing more until a manager reopens it.
  assert.equal((await api("POST", shop(`/days/${today}/sales`), { payment: "cash", lines: [{ option_id: ids.retail, quantity: 1 }] }, tokens.wanjiku)).body.error, "day_closed");
  assert.equal((await api("POST", shop(`/days/${today}/reopen`), {}, tokens.wanjiku)).status, 403);
  assert.equal((await api("POST", shop(`/days/${today}/reopen`), {}, tokens.butcher)).status, 200);
  assert.equal((await api("POST", shop(`/days/${today}/close`), { cash_counted: 17_700, till_reported: 22_600 }, tokens.butcher)).status, 200);
});

test("the week: profit per item, expenses, and who was short", async () => {
  const week = await api("GET", shop("/period"), undefined, tokens.butcher);
  assert.equal(week.status, 200, JSON.stringify(week.body));
  const beef = week.body.items.find((item: { id: string }) => item.id === ids.Beef);
  // 58 kg left the shop (52 sold, 6 unrecorded) at the 550 a kilo paid for the delivery.
  assert.equal(beef.out, 58);
  assert.equal(beef.costMinor, 58 * 55_000);
  assert.deepEqual(week.body.missingCost, ["Goat"]);
  assert.equal(week.body.expensesMinor, 50_000);
  assert.equal(week.body.cashShortMinor, 30_000);
  assert.equal(week.body.daily.length, 1);
  assert.equal(week.body.daily[0].cashDifferenceMinor, -30_000);
  // The manager closed it last, so the shortage is put to them.
  const people = Object.values(week.body.byPerson) as Array<{ name: string; count: number; shortMinor: number }>;
  assert.equal(people.find((person) => person.name === "Owner Kamau Butchery")?.shortMinor, 30_000);
  assert.equal(people.find((person) => person.name === "Wanjiku")?.count, 2);
});
