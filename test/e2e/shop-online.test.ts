// Online orders in the shop book: what customers order from Zaina comes into
// the day's book by itself, takes its stock, and its money is counted where
// it went: the till (paid by M-Pesa to it), neither drawer nor till (paid
// online), or "to collect" (paid on delivery) until the team marks it in;
// the close asks about each. A cancelled order leaves the book. And the
// other way: the online menu's stock is the shelf's, and stock gone overnight
// (last night's count against this morning's) is the owner's to know at once.

import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { apiFor, eventually, PASSWORD, startPlatform, type Api, type Platform } from "./harness.ts";

const PORT = 5145;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = "https://choma.example";
const APP_SECRET = "shop-online-app-secret";
const NUMBER_ID = "100200300666";
const OWNER = "254700666111";
const ATTENDANT = "254700666222";

let platform: Platform;
let api: Api;
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
const refs: Record<string, string> = {};
let today = "";
const staff = (method: string, route: string, body?: unknown, token = tokens.owner) => api(method, `/v1/staff/businesses/choma${route}`, body, token);
const day = async (token = tokens.owner) => (await staff("GET", `/shop/days/${today}`, undefined, token)).body;
const raw64 = (tool: string, args: Record<string, unknown>) => `TEST:raw64 ${tool} ${Buffer.from(JSON.stringify(args)).toString("base64")}`;
const sent = (to: string) => platform.log("whatsapp").filter((entry) => entry.to === to && (entry.kind === "text" || entry.kind === "interactive"));
const last = (to: string) => sent(to).at(-1)!;

async function login(email: string) {
  const response = await api("POST", "/v1/staff/login", { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.token as string;
}

/** A customer orders through Zaina's chat; resolves with what the order tool said. */
async function order(args: Record<string, unknown>, business = "choma", expectOk = true): Promise<any> {
  const opened = await fetch(`${BASE}/v1/sessions`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ business }) });
  assert.equal(opened.status, 201);
  const chat = await opened.json() as { token: string };
  const say = async (message: string) => {
    const response = await fetch(`${BASE}/v1/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${chat.token}`, origin: ORIGIN }, body: JSON.stringify({ message }) });
    const body = await response.json() as any;
    assert.equal(response.status, 200, JSON.stringify(body));
    return body.reply as string;
  };
  await say("Hi, I'm Achieng Otieno, 0722 345 678. I'd like to order some meat.");
  const reply = await say(raw64("place_order", { name: "Achieng Otieno", phone: "0722 345 678", ...args }));
  const result = JSON.parse(reply.split("\n")[0].replace(/^(System|Tool) said: /, ""));
  if (expectOk) assert.equal(result.ok, true, reply);
  const link = /\n\nPay for your order here:\n(\S+)$/.exec(reply)?.[1];
  return { ...result, payment_link: link };
}

/** The customer sends their M-Pesa code; the team checks it and confirms. */
async function payByCode(placed: any, code: string) {
  const token = /\/pay\/o\/([A-Za-z0-9_-]{24,64})$/.exec(placed.payment_link)![1];
  await fetch(`${BASE}/pay/o/${token}/mpesa-code`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code }).toString() });
  const row = (await platform.db.query("select id from orders where reference = $1", [placed.reference])).rows[0];
  const detail = (await staff("GET", `/orders/${row.id}`)).body;
  assert.equal((await staff("POST", `/order-payments/${detail.payments[0].id}/confirm`, {})).status, 200);
}

let counter = 0;
async function whatsapp(from: string, body: string): Promise<string> {
  counter += 1;
  const before = sent(from).length;
  const payload = { object: "whatsapp_business_account", entry: [{ id: "900800700666", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { display_phone_number: "254700500666", phone_number_id: NUMBER_ID },
    contacts: [{ profile: { name: "Someone" }, wa_id: from }],
    messages: [{ from, id: `wamid.o-${counter}-${randomBytes(4).toString("hex")}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }],
  } }] }] };
  const raw = JSON.stringify(payload);
  const response = await fetch(`${BASE}/v1/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}` }, body: raw });
  assert.equal(response.status, 200);
  await eventually(() => sent(from).length > before, `a reply to ${from}`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  return sent(from).slice(before).map((entry) => entry.text).join("\n");
}

before(async () => {
  platform = await startPlatform({ port: PORT, env: { PUBLIC_BASE_URL: BASE, WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: "verify-token-for-tests-666", WHATSAPP_BATCH_MS: "0", SHOP_ONLINE_INTERVAL_MS: "300", RESEND_API_KEY: "re_scripted", ALERT_FROM_EMAIL: "alerts@example.com" } });
  api = apiFor(platform.base);
  platform.cli("create-staff.ts", ["--email", "ops@example.com", "--name", "Ops", "--platform-admin"], { STAFF_PASSWORD: PASSWORD });
  tokens.ops = await login("ops@example.com");
  const created = await api("POST", "/v1/platform/businesses", { id: "choma", name: "Choma Corner", tier: "full", business_type: "general", allowed_origins: [ORIGIN], owner: { email: "choma@example.com", name: "Mama Choma", password: PASSWORD } }, tokens.ops);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  tokens.owner = await login("choma@example.com");
  assert.equal((await staff("POST", "/members", { email: "juma@example.com", name: "Juma Attendant", password: PASSWORD, role: "agent" })).status, 201);
  tokens.juma = await login("juma@example.com");
  assert.equal((await staff("PUT", "/whatsapp", { phone_number_id: NUMBER_ID, waba_id: "900800700666", access_token: "EAAG-test-token-0000000000" }, tokens.ops)).status, 200);
  for (const [who, number] of [["owner", OWNER], ["juma", ATTENDANT]] as const) {
    const code = (await staff("POST", "/my-whatsapp", {}, tokens[who])).body.code;
    assert.match(await whatsapp(number, `LINK ${code}`), /^Karibu, [^!]+! Linked\./);
  }
});

after(async () => {
  await platform?.stop();
});

test("set up: the online menu and the book, each way of selling linked to what customers order", async () => {
  assert.equal((await staff("PUT", "/capabilities", { enabled: ["orders"] })).status, 200);
  for (const item of [{ name: "Beef 1 kg", price: "750", unit: "per kg", stock: 30 }, { name: "Samosa", price: "50" }]) {
    const added = await staff("POST", "/price-list", item);
    assert.equal(added.status, 201, JSON.stringify(added.body));
    ids[item.name] = added.body.id ?? added.body.item?.id;
  }
  assert.equal((await staff("PUT", "/order-settings", { delivery: true, zones: [{ name: "Kawangware", fee: 100 }], collection: true, collection_point: "The counter", pay_on_delivery: true })).status, 200);
  assert.equal((await staff("PUT", "/payments/mpesa-manual", { type: "till", number: "5566778" })).status, 200);

  assert.equal((await staff("PUT", "/shop/status", { enabled: true })).status, 200);
  const shop = (await staff("GET", "/shop")).body;
  today = shop.today;
  ids.Beef = (await staff("POST", "/shop/items", { name: "Beef", unit: "kg", cost: 550 })).body.id;
  const linked = await staff("POST", "/shop/options", { name: "Beef", kind: "retail", unit: "kg", price: 750, stock_item_id: ids.Beef, price_item_id: ids["Beef 1 kg"] });
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  ids.beef = linked.body.id;
  // One way of selling per online item; and only this business's own.
  assert.equal((await staff("POST", "/shop/options", { name: "Beef again", kind: "retail", unit: "kg", price: 750, stock_item_id: ids.Beef, price_item_id: ids["Beef 1 kg"] })).body.error, "online_item_taken");
  assert.equal((await staff("POST", "/shop/options", { name: "Other", kind: "retail", unit: "kg", price: 750, stock_item_id: ids.Beef, price_item_id: "00000000-0000-4000-8000-000000000000" })).body.error, "invalid_online_item");
  assert.equal((await staff("GET", "/shop")).body.options.find((option: any) => option.id === ids.beef).priceItemId, ids["Beef 1 kg"]);
  assert.equal((await staff("PUT", `/shop/days/${today}/counts`, { kind: "opening", counts: [{ item_id: ids.Beef, quantity: 20 }] }, tokens.juma)).status, 200);
});

test("an order paid on delivery comes into the book by itself: stock off the shelf, its money to collect", async () => {
  const placed = await order({ items: [{ id: ids["Beef 1 kg"], quantity: 2 }, { id: ids.Samosa, quantity: 3 }], fulfilment: "delivery", delivery_area: "Kawangware", address: "Stage 56", pay_on_delivery: true });
  assert.deepEqual([placed.status, placed.total], ["confirmed and being prepared", "KSh 1,750"]);
  refs.delivery = placed.reference;
  // Nobody opens the book: the minute's sweep brings it in.
  await eventually(async () => (await platform.db.query("select 1 from shop_sales where order_reference = $1", [placed.reference])).rows.length === 1, "the order in the book");

  const view = await day();
  const sale = view.sales.find((entry: any) => entry.orderReference === placed.reference);
  assert.deepEqual([sale.channel, sale.payment, sale.totalMinor, sale.soldBy], ["online", "on_delivery", 175_000, null]);
  assert.deepEqual(sale.lines.map((line: any) => [line.name, line.quantity, line.unit, line.totalMinor]), [["Beef 1 kg", 2, "kg", 150_000], ["Samosa", 3, "pc", 15_000], ["Delivery", 1, "trip", 10_000]]);
  assert.deepEqual(view.reckoning.sales.byChannel.online, { count: 1, totalMinor: 175_000 });
  assert.equal(view.reckoning.sales.byPayment.on_delivery, 175_000);
  assert.equal(view.reckoning.cash.expectedMinor, 0, "not in the drawer until it's handed in");
  assert.deepEqual([view.reckoning.items[0].sold, view.reckoning.items[0].expected], [2, 18]);

  // The attendant: not their sale, but theirs to collect; the order itself is cancelled under Orders.
  const theirs = await day(tokens.juma);
  assert.equal(theirs.sales.length, 0);
  assert.deepEqual(theirs.toCollect.map((entry: any) => [entry.orderReference, entry.totalMinor]), [[placed.reference, 175_000]]);
  assert.equal("reckoning" in theirs, false, "attendants count blind");
  assert.equal((await staff("POST", `/shop/sales/${sale.id}/void`, { reason: "Not here" }, tokens.juma)).body.error, "online_order");
});

test("paid to the shop's till: in the book once confirmed, in the till's M-Pesa; a counter sale with the same code is that order", async () => {
  const placed = await order({ items: [{ id: ids["Beef 1 kg"], quantity: 1 }], fulfilment: "collection" });
  assert.equal(placed.status, "waiting for payment");
  const owners = await whatsapp(OWNER, "today");
  assert.match(owners, /Online orders waiting to be accepted or paid: 1, KSh 750\. Each comes into the book once it's confirmed\./);
  assert.equal((await day()).sales.some((entry: any) => entry.orderReference === placed.reference), false, "not before it's confirmed");
  await payByCode(placed, "qk12abc34d");
  const sale = (await day()).sales.find((entry: any) => entry.orderReference === placed.reference);
  assert.deepEqual([sale.payment, sale.mpesaCode, sale.totalMinor], ["mpesa", "QK12ABC34D", 75_000]);

  // Juma took the money at the counter and recorded it before the team confirmed the order.
  const second = await order({ items: [{ id: ids["Beef 1 kg"], quantity: 1 }], fulfilment: "collection" });
  const counter = await staff("POST", `/shop/days/${today}/sales`, { payment: "mpesa", mpesa_code: "QK55XYZ22B", lines: [{ option_id: ids.beef, quantity: 1 }] }, tokens.juma);
  assert.equal(counter.status, 201);
  await payByCode(second, "QK55XYZ22B");
  const view = await day();
  const linked = view.sales.filter((entry: any) => entry.mpesaCode === "QK55XYZ22B");
  assert.equal(linked.length, 1, "counted once");
  assert.deepEqual([linked[0].id, linked[0].orderReference, linked[0].soldByName], [counter.body.id, second.reference, "Juma Attendant"]);
  assert.equal(view.reckoning.mpesa.expectedMinor, 150_000);
  assert.equal(view.reckoning.items[0].expected, 16);
});

test("a cancelled order leaves the book; one paid on delivery is marked in when the money comes", async () => {
  const cancelled = await order({ items: [{ id: ids.Samosa, quantity: 2 }], fulfilment: "collection", pay_on_delivery: true });
  assert.ok((await day()).sales.some((entry: any) => entry.orderReference === cancelled.reference && !entry.voided));
  const row = (await platform.db.query("select id from orders where reference = $1", [cancelled.reference])).rows[0];
  assert.equal((await staff("POST", `/orders/${row.id}/cancel`, { reason: "Customer called off" })).status, 200);
  const gone = (await day()).sales.find((entry: any) => entry.orderReference === cancelled.reference);
  assert.deepEqual([gone.voided, gone.voidReason], [true, `Online order ${cancelled.reference} was cancelled`]);

  const collected = await order({ items: [{ id: ids.Samosa, quantity: 4 }], fulfilment: "collection", pay_on_delivery: true });
  const sale = (await day(tokens.juma)).toCollect.find((entry: any) => entry.orderReference === collected.reference);
  assert.equal((await staff("POST", `/shop/sales/${sale.id}/settle`, { payment: "bank" }, tokens.juma)).status, 400);
  assert.equal((await staff("POST", `/shop/sales/${sale.id}/settle`, { payment: "cash" }, tokens.juma)).status, 200);
  const view = await day();
  assert.equal(view.sales.find((entry: any) => entry.id === sale.id).payment, "cash");
  assert.equal(view.reckoning.cash.expectedMinor, 20_000);
  // Another business's owner can't reach it.
  assert.equal((await api("POST", "/v1/platform/businesses", { id: "rival", name: "Rival Grill", tier: "full", business_type: "general", owner: { email: "rival@example.com", name: "Rival", password: PASSWORD } }, tokens.ops)).status, 201);
  assert.equal((await api("POST", `/v1/staff/businesses/choma/shop/sales/${sale.id}/settle`, { payment: "mpesa" }, await login("rival@example.com"))).status, 404);
  assert.equal((await api("POST", `/v1/staff/businesses/rival/shop/sales/${sale.id}/settle`, { payment: "mpesa" }, await login("rival@example.com"))).status, 404);
});

test("on WhatsApp: today shows the online orders; the close asks how each delivery was paid, and the owner's report adds up", async () => {
  assert.match(await whatsapp(OWNER, "ON"), /WhatsApp alerts for Choma Corner are on/);
  const juma = await whatsapp(ATTENDANT, "today");
  assert.match(juma, new RegExp(`Online orders to be paid on delivery: ${refs.delivery} KSh 1,750\\. At the close, I'll ask how each was paid\\.`));
  const owners = await whatsapp(OWNER, "today");
  assert.match(owners, /Online orders: 4, KSh 3,450 \(KSh 1,750 to collect on delivery\)\./);

  assert.match(await whatsapp(ATTENDANT, "close"), /\(1 of 1\)\nHow much Beef is left, in kg\?/);
  assert.match(await whatsapp(ATTENDANT, "16"), new RegExp(`Online order ${refs.delivery} \\(KSh 1,750\\) was to be paid on delivery\\. How was it paid\\?`));
  assert.deepEqual(last(ATTENDANT).buttons, ["Cash", "M-Pesa", "Not yet"]);
  assert.match(await whatsapp(ATTENDANT, "Cash"), /Now count the cash in the drawer/);
  assert.match(await whatsapp(ATTENDANT, "1950"), /Last one: the M-Pesa total/);
  const summary = await whatsapp(ATTENDANT, "1500");
  assert.match(summary, new RegExp(`Paid on delivery: ${refs.delivery} cash\\.\\nCash in the drawer KSh 1,950, M-Pesa statement KSh 1,500\\.`));
  assert.match(await whatsapp(ATTENDANT, "YES"), /is closed\. Thank you: the owner has the day's report\./);
  await eventually(() => sent(OWNER).some((entry) => /Shop book closed/.test(entry.text ?? "") && /Online orders: 4, KSh 3,450\./.test(entry.text ?? "") && /Cash matches\./.test(entry.text ?? "")), "the owner's report, adding up");

  // An order after the close goes into the next day's book, never the closed one.
  const late = await order({ items: [{ id: ids.Samosa, quantity: 1 }], fulfilment: "collection", pay_on_delivery: true });
  await eventually(async () => (await platform.db.query("select to_char(d.day, 'YYYY-MM-DD') as day from shop_sales s join shop_days d on d.id = s.day_id where s.order_reference = $1", [late.reference])).rows[0]?.day > today, "the late order on the next day");
  assert.equal((await day()).sales.some((entry: any) => entry.orderReference === late.reference), false);
});

test("the online menu's stock is the shelf's; stock gone overnight reaches the owner at once", async () => {
  assert.equal((await api("POST", "/v1/platform/businesses", { id: "duka", name: "Duka la Nyama", tier: "full", business_type: "general", allowed_origins: [ORIGIN], owner: { email: "duka@example.com", name: "Bi Duka", password: PASSWORD } }, tokens.ops)).status, 201);
  const owner = await login("duka@example.com");
  const duka = (method: string, route: string, body?: unknown) => api(method, `/v1/staff/businesses/duka${route}`, body, owner);
  assert.equal((await duka("PUT", "/capabilities", { enabled: ["orders"] })).status, 200);
  const goatOnline = (await duka("POST", "/price-list", { name: "Goat 1 kg", price: "850", unit: "per kg" })).body;
  const goatId = goatOnline.id ?? goatOnline.item?.id;
  assert.equal((await duka("PUT", "/order-settings", { delivery: false, collection: true, collection_point: "The counter", pay_on_delivery: true })).status, 200);
  assert.equal((await duka("PUT", "/payments/mpesa-manual", { type: "till", number: "5566779" })).status, 200);
  assert.equal((await duka("PUT", "/shop/status", { enabled: true })).status, 200);
  const day = (await duka("GET", "/shop")).body.today as string;
  const yesterday = new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const goat = (await duka("POST", "/shop/items", { name: "Goat", unit: "kg", cost: 650 })).body.id;
  assert.equal((await duka("POST", "/shop/options", { name: "Goat", kind: "retail", unit: "kg", price: 850, stock_item_id: goat, price_item_id: goatId })).status, 201);
  const online = async () => (await platform.db.query("select stock_quantity from price_items where id = $1", [goatId])).rows[0].stock_quantity as number | null;
  await duka("GET", "/shop");
  assert.equal(await online(), null, "never counted: left as it was");
  assert.equal((await duka("GET", "/price-list")).body.stock_from_book[0], goatId);

  // Yesterday: 6 kg in the morning, none sold, 6 kg at the close.
  assert.equal((await duka("PUT", `/shop/days/${yesterday}/counts`, { kind: "opening", counts: [{ item_id: goat, quantity: 6 }] })).status, 200);
  assert.equal((await duka("POST", `/shop/days/${yesterday}/close`, { counts: [{ item_id: goat, quantity: 6 }], cash_counted: 0 })).status, 200);
  await eventually(async () => (await online()) === 6, "before this morning's count, last night's 6 kg online");

  // This morning: 5 kg. One went while the shop was shut.
  const counted = await duka("PUT", `/shop/days/${day}/counts`, { kind: "opening", counts: [{ item_id: goat, quantity: 5 }] });
  const row = counted.body.reckoning.items[0];
  assert.deepEqual([row.lastNight, row.opening, row.overnight, row.overnightMinor, row.onHand], [6, 5, 1, 85_000, 5]);
  assert.deepEqual(counted.body.lastNight, { day: yesterday, counted: true });
  assert.equal(counted.body.reckoning.overnightMinor, 85_000);
  const alert = await eventually(() => platform.log("emails").find((email: any) => /Stock gone overnight/.test(email.subject) && email.to.includes("duka@example.com")), "the owner's overnight alert");
  assert.match(alert.text, /Goat 5 kg against 6, so 1 kg gone \(KSh 850\)/);
  // Saving the same count again doesn't tell them twice.
  await duka("PUT", `/shop/days/${day}/counts`, { kind: "opening", counts: [{ item_id: goat, quantity: 5 }] });
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(platform.log("emails").filter((email: any) => /Stock gone overnight/.test(email.subject) && email.to.includes("duka@example.com")).length, 1);
  await eventually(async () => (await online()) === 5, "the online menu follows the morning count");

  // 4.5 kg sold at the counter: half a kilo left, so not one more kilo online.
  assert.equal((await duka("POST", `/shop/days/${day}/sales`, { payment: "cash", lines: [{ option_id: (await duka("GET", "/shop")).body.options[0].id, quantity: 4.5 }] })).status, 201);
  await eventually(async () => (await online()) === 0, "sold out online");
  const refused = await order({ items: [{ id: goatId, quantity: 1 }], fulfilment: "collection" }, "duka", false);
  assert.equal(refused.error, "out_of_stock");

  // A delivery: back online. An order waiting for payment holds its kilos until it's paid or lapses.
  assert.equal((await duka("POST", `/shop/days/${day}/moves`, { kind: "received", item_id: goat, quantity: 10, paid_from: "owner" })).status, 201);
  await eventually(async () => (await online()) === 10, "back after the delivery");
  const waiting = await order({ items: [{ id: goatId, quantity: 3 }], fulfilment: "collection" }, "duka");
  assert.equal(waiting.status, "waiting for payment");
  await duka("GET", `/shop/days/${day}`);
  assert.equal(await online(), 7, "10.5 on the shelf, 3 held");
  // The week counts what went overnight as stock that left, and as something to explain.
  const week = (await duka("GET", `/shop/period?from=${yesterday}&to=${day}`)).body;
  assert.equal(week.overnightMinor, 85_000);
  assert.equal(week.items[0].out, 1 + 4.5);
});
