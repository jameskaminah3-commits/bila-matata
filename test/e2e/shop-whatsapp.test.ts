// The shop book on WhatsApp (src/shop/whatsapp.ts): the owner and an
// attendant, each on their own linked number, keep the counter's day by
// message. WhatsApp's own list and buttons; nothing saved until YES;
// attendants see only their own sales; the close reaches the owner.

import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { apiFor, eventually, PASSWORD, startPlatform, type Api, type Platform } from "./harness.ts";

const PORT = 5143;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_SECRET = "shop-whatsapp-app-secret";
const NUMBER_ID = "100200300555";
const OWNER = "254700555111";
const ATTENDANT = "254700555222";

let platform: Platform;
let api: Api;
const tokens: Record<string, string> = {};
const shop = (path: string, body?: unknown, token = tokens.owner, method = "POST") => api(method, `/v1/staff/businesses/nyama/shop${path}`, body, token);
const raw64 = (tool: string, args: Record<string, unknown>) => `TEST:raw64 ${tool} ${Buffer.from(JSON.stringify(args)).toString("base64")}`;
const sent = (to: string) => platform.log("whatsapp").filter((entry) => entry.to === to && (entry.kind === "text" || entry.kind === "interactive"));
const ids: Record<string, string> = {};

let counter = 0;
/** A message to the business's WhatsApp number; resolves with what was sent back. */
async function whatsapp(from: string, body: string): Promise<string> {
  counter += 1;
  const before = sent(from).length;
  const payload = { object: "whatsapp_business_account", entry: [{ id: "900800700555", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { display_phone_number: "254700500555", phone_number_id: NUMBER_ID },
    contacts: [{ profile: { name: "Someone" }, wa_id: from }],
    messages: [{ from, id: `wamid.s-${counter}-${randomBytes(4).toString("hex")}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }],
  } }] }] };
  const raw = JSON.stringify(payload);
  const response = await fetch(`${BASE}/v1/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}` }, body: raw });
  assert.equal(response.status, 200);
  await eventually(() => sent(from).length > before, `a reply to ${from}`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  return sent(from).slice(before).map((entry) => entry.text).join("\n");
}
const last = (to: string) => sent(to).at(-1)!;

async function login(email: string) {
  const response = await api("POST", "/v1/staff/login", { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.token as string;
}

before(async () => {
  platform = await startPlatform({ port: PORT, env: { PUBLIC_BASE_URL: BASE, WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: "verify-token-for-tests-555", WHATSAPP_BATCH_MS: "0", SHOP_REMINDER_INTERVAL_MS: "300" } });
  api = apiFor(platform.base);
  platform.cli("create-staff.ts", ["--email", "ops@example.com", "--name", "Ops", "--platform-admin"], { STAFF_PASSWORD: PASSWORD });
  tokens.ops = await login("ops@example.com");
  assert.equal((await api("POST", "/v1/platform/businesses", { id: "nyama", name: "Nyama Choice", tier: "full", business_type: "general", owner: { email: "nyama@example.com", name: "Mama Wairimu", password: PASSWORD } }, tokens.ops)).status, 201);
  tokens.owner = await login("nyama@example.com");
  assert.equal((await api("POST", "/v1/staff/businesses/nyama/members", { email: "juma@example.com", name: "Juma Attendant", password: PASSWORD, role: "agent" }, tokens.owner)).status, 201);
  tokens.juma = await login("juma@example.com");
  assert.equal((await api("PUT", "/v1/staff/businesses/nyama/whatsapp", { phone_number_id: NUMBER_ID, waba_id: "900800700555", access_token: "EAAG-test-token-0000000000" }, tokens.ops)).status, 200);
  for (const [who, number] of [["owner", OWNER], ["juma", ATTENDANT]] as const) {
    const code = (await api("POST", "/v1/staff/businesses/nyama/my-whatsapp", {}, tokens[who])).body.code;
    assert.match(await whatsapp(number, `LINK ${code}`), /^Karibu, [^!]+! Linked\. This number now manages Nyama Choice/);
  }
});

after(async () => {
  await platform?.stop();
});

test("off, nothing changes: MENU and a sale go to Zaina as before", async () => {
  await whatsapp(ATTENDANT, "beef 2 cash");
  assert.notEqual(last(ATTENDANT).kind, "interactive");
});

test("on: the owner sets up two items; MENU is WhatsApp's own list, a manager's longer than an attendant's", async () => {
  assert.equal((await api("PATCH", "/v1/platform/businesses/nyama/shop-book", { enabled: true }, tokens.ops)).status, 200);
  for (const [name, cost] of [["Beef", 550], ["Goat", 650]] as const) ids[name] = (await shop("/items", { name, unit: "kg", cost })).body.id;
  ids.beef = (await shop("/options", { name: "Beef", kind: "retail", unit: "kg", price: 750, stock_item_id: ids.Beef })).body.id;
  ids.goat = (await shop("/options", { name: "Goat", kind: "retail", unit: "kg", price: 850, stock_item_id: ids.Goat })).body.id;
  await whatsapp(ATTENDANT, "menu");
  const theirs = last(ATTENDANT);
  assert.equal(theirs.kind, "interactive");
  assert.ok(theirs.rows.includes("Today's sales") && theirs.rows.includes("Close the day") && theirs.rows.includes("Kiswahili") && !theirs.rows.includes("This week"), JSON.stringify(theirs.rows));
  await whatsapp(OWNER, "Menu");
  assert.ok(last(OWNER).rows.includes("This week"));
  // A row tapped comes back as its title.
  assert.match(await whatsapp(ATTENDANT, "Record a sale"), /beef 2 cash/);
});

test("the morning count, one question at a time: just numbers, then YES", async () => {
  // Kept out of the way of the reminder test below, whatever time this runs.
  assert.equal((await shop("", { remind_at: "23:59" }, tokens.owner, "PATCH")).status, 200);
  assert.match(await whatsapp(ATTENDANT, "morning"), /^Morning count \(1 of 2\)\nHow much Beef do you have, in kg\?\nSend a number, like 12 or 0\.5\. Send 0 if there's none\.$/);
  assert.match(await whatsapp(ATTENDANT, "what?"), /^Just the number, please, or NO to stop\.\n\nMorning count \(1 of 2\)/);
  assert.match(await whatsapp(ATTENDANT, "42 kg"), /^Morning count \(2 of 2\)\nHow much Goat/);
  assert.match(await whatsapp(ATTENDANT, "18"), /Morning count, .*: Beef 42 kg, Goat 18 kg\./);
  assert.deepEqual(last(ATTENDANT).buttons, ["YES", "NO"]);
  assert.match(await whatsapp(ATTENDANT, "YES"), /Morning count saved/);
});

test("the counter's day by message: each entry shown with YES and NO buttons, saved only on YES", async () => {
  assert.match(await whatsapp(ATTENDANT, "beef 2 cash"), /Sale: Beef 2 kg × KSh 750 = KSh 1,500\.\nTotal KSh 1,500, cash\./);
  assert.match(await whatsapp(ATTENDANT, "yes"), /^Saved: KSh 1,500\. Your sales today: KSh 1,500 from 1\./);
  // By the money asked for, with the M-Pesa code; the same code twice is refused.
  assert.match(await whatsapp(ATTENDANT, "beef ya 500 mpesa SLK4H7XQ2P"), /Total KSh 500, M-Pesa SLK4H7XQ2P/);
  assert.match(await whatsapp(ATTENDANT, "YES"), /^Saved: KSh 500/);
  await whatsapp(ATTENDANT, "goat 1 mpesa SLK4H7XQ2P");
  assert.match(await whatsapp(ATTENDANT, "YES"), /^Not saved: M-Pesa code SLK4H7XQ2P is already on a sale/);
  // NO saves nothing.
  await whatsapp(ATTENDANT, "goat 1 cash");
  assert.match(await whatsapp(ATTENDANT, "NO"), /Cancelled: nothing was changed/);
  // A quick sale: just the money.
  assert.match(await whatsapp(ATTENDANT, "sold 1200 cash"), /Sale: Sale: KSh 1,200/);
  await whatsapp(ATTENDANT, "YES");
  // Messier words go to Zaina, with the same tools and the same YES.
  assert.match(await whatsapp(ATTENDANT, raw64("prepare_shop_expense", { category: "charcoal", amount: 300 })), /Money out: Charcoal KSh 300, from the drawer\./);
  assert.match(await whatsapp(ATTENDANT, "YES"), /^Saved\./);
  // Cancelling the last sale, with why; the owner hears.
  assert.match(await whatsapp(ATTENDANT, "cancel last sale wrong amount"), /Cancel your sale at .*: Sale 1 sale, KSh 1,200 \(cash\)\.\nWhy: Wrong amount/);
  assert.match(await whatsapp(ATTENDANT, "YES"), /Cancelled\. The owner has been told\./);
});

test("in Kiswahili: the menu, the words and the buttons", async () => {
  assert.equal(await whatsapp(ATTENDANT, "KISWAHILI"), "Sawa: nitajibu kwa Kiswahili. Tuma MENYU kuanza.");
  await whatsapp(ATTENDANT, "menyu");
  assert.ok(last(ATTENDANT).rows.includes("Mauzo ya leo") && last(ATTENDANT).rows.includes("Funga siku") && last(ATTENDANT).rows.includes("English"), JSON.stringify(last(ATTENDANT).rows));
  assert.match(await whatsapp(ATTENDANT, "beef nusu kilo cash"), /^Mauzo: Beef 0\.5 kg × KSh 750 = KSh 375\.\nJumla KSh 375, taslimu\./);
  assert.deepEqual(last(ATTENDANT).buttons, ["NDIO", "HAPANA"]);
  assert.match(await whatsapp(ATTENDANT, "NDIO"), /^Imehifadhiwa: KSh 375\. Mauzo yako ya leo: KSh 2,375 \(mauzo 3\)\./);
  assert.equal(await whatsapp(ATTENDANT, "English"), "Done: I'll reply in English. Send MENU to start.");
});

test("today: an attendant sees their own sales; the owner, the drawer and the stock", async () => {
  const theirs = await whatsapp(ATTENDANT, "mauzo");
  assert.match(theirs, /^Your sales today: KSh 2,375 from 3\./);
  assert.doesNotMatch(theirs, /drawer|should be left/i);
  const owners = await whatsapp(OWNER, "Today's sales");
  assert.match(owners, /Today so far: sales KSh 2,375 from 3\./);
  // No float set: 1,875 cash less 300 charcoal.
  assert.match(owners, /The drawer should hold KSh 1,575/);
  assert.match(owners, /Should be left: Beef 38\.833 kg, Goat 18 kg/);
});

test("left open past its reminder time: the owner is told, the attendant nudged, once", async () => {
  assert.match(await whatsapp(OWNER, "ON"), /WhatsApp alerts for Nyama Choice are on/);
  assert.equal((await shop("", { remind_at: "00:00" }, tokens.owner, "PATCH")).body.remindAt, "00:00");
  await eventually(() => sent(OWNER).some((entry) => /Shop book not closed yet/.test(entry.text ?? "") && /3 sales so far \(KSh 2,375\)/.test(entry.text ?? "")), "the owner's reminder", 15_000);
  await eventually(() => sent(ATTENDANT).some((entry) => entry.text === "Time to close the day. Send CLOSE and I'll ask you one step at a time."), "the attendant's nudge", 15_000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(sent(OWNER).filter((entry) => /Shop book not closed yet/.test(entry.text ?? "")).length, 1, "once a day");
});

test("the close, one question at a time; the owner's WhatsApp gets the day's report; the week's profit", async () => {
  assert.match(await whatsapp(ATTENDANT, "close"), /^Closing .* \(1 of 2\)\nHow much Beef is left, in kg\?/);
  assert.match(await whatsapp(ATTENDANT, "38.5"), /\(2 of 2\)\nHow much Goat is left/);
  assert.match(await whatsapp(ATTENDANT, "18"), /Now count the cash in the drawer, the float too\. How many shillings\?/);
  // Short by 100: the drawer should hold 1,575.
  assert.match(await whatsapp(ATTENDANT, "1,475"), /Last one: the M-Pesa total/);
  assert.deepEqual(last(ATTENDANT).buttons, ["Skip"]);
  const summary = await whatsapp(ATTENDANT, "Skip");
  assert.match(summary, /Close .*:\nLeft: Beef 38\.5 kg, Goat 18 kg\.\nCash in the drawer KSh 1,475\./);
  assert.doesNotMatch(summary, /short/i, "the attendant counts blind");
  const closed = await whatsapp(ATTENDANT, "YES");
  assert.match(closed, /is closed\. Thank you: the owner has the day's report\. Your sales: KSh 2,375 from 3\./);
  assert.doesNotMatch(closed, /short/);
  await eventually(() => sent(OWNER).some((entry) => /Shop book closed/.test(entry.text ?? "") && /Cash short KSh 100/.test(entry.text ?? "")), "the owner's closing report on WhatsApp");
  // Closed: nothing more goes in from WhatsApp either.
  await whatsapp(ATTENDANT, "beef 1 cash");
  assert.match(await whatsapp(ATTENDANT, "YES"), /^Not saved: .* is closed/);
  const week = await whatsapp(OWNER, "This week");
  assert.match(week, /This week \(1 day, 1 closed\): sales KSh 2,375\./);
  // 3.5 kg of beef left the shop at 550: 2,375 − 1,925 − 300 charcoal.
  assert.match(week, /Profit KSh 150/);
  assert.match(week, /To explain: cash short KSh 100/);
});

test("sold by the money: worked out in kg at the set price, and one tap on how it was paid saves it", async () => {
  // The day reopened by the owner, for a few more sales.
  const day = (await shop("", undefined, tokens.owner, "GET")).body.today as string;
  assert.equal((await shop(`/days/${day}/reopen`)).status, 200);
  // "ksh 100 beef", no payment word: 100 / 750 = 0.133 kg, and how it was paid is asked with buttons.
  const asked = await whatsapp(ATTENDANT, "ksh 100 beef");
  assert.match(asked, /Sale: Beef 0\.133 kg × KSh 750 = KSh 100\.\nTotal KSh 100\.\nHow was it paid\? Tap Cash or M-Pesa to save it/);
  assert.deepEqual(last(ATTENDANT).buttons, ["Cash", "M-Pesa", "Cancel"]);
  // The tap is the confirmation: saved, no YES needed.
  assert.match(await whatsapp(ATTENDANT, "Cash"), /^Saved: KSh 100\./);
  // With the payment word in it, the usual YES.
  assert.match(await whatsapp(ATTENDANT, "200 bob goat mpesa"), /Sale: Goat 0\.235 kg × KSh 850 = KSh 200\.\nTotal KSh 200, M-Pesa\./);
  assert.match(await whatsapp(ATTENDANT, "YES"), /^Saved: KSh 200\./);
  // Credit needs a name: asked again until it has one.
  await whatsapp(ATTENDANT, "beef ya 300");
  assert.match(await whatsapp(ATTENDANT, "credit"), /Who owes it\?/);
  assert.match(await whatsapp(ATTENDANT, "credit hotel baraka"), /^Saved: KSh 300\./);
  // Anything else stops the question; Cancel saves nothing.
  await whatsapp(ATTENDANT, "goat ya 400");
  assert.match(await whatsapp(ATTENDANT, "blah"), /Cash, M-Pesa, or credit with a name, please\./);
  assert.match(await whatsapp(ATTENDANT, "Cancel"), /Cancelled: nothing was changed/);
  const sales = (await shop(`/days/${day}`, undefined, tokens.owner, "GET")).body.sales.filter((sale: any) => !sale.voided && sale.totalMinor <= 30_000 && sale.channel !== "online");
  assert.deepEqual(sales.map((sale: any) => [sale.totalMinor, sale.payment]).sort(), [[10_000, "cash"], [20_000, "mpesa"], [30_000, "credit"]]);
});

test("at a busy counter: a second tap saves once, a stray tap or a new sale says what wasn't saved, YES asks again with its buttons", async () => {
  const day = (await shop("", undefined, tokens.owner, "GET")).body.today as string;
  const count = async (totalMinor: number) => (await shop(`/days/${day}`, undefined, tokens.owner, "GET")).body.sales.filter((sale: any) => !sale.voided && sale.totalMinor === totalMinor).length;
  // "sold 1200" without how it was paid: asked, like any sale.
  assert.match(await whatsapp(ATTENDANT, "sold 1200"), /Sale: KSh 1,200\.\nTotal KSh 1,200\.\nHow was it paid\?/);
  // YES isn't an answer here: the question comes back, with its buttons.
  assert.match(await whatsapp(ATTENDANT, "YES"), /How was it paid\?/);
  assert.deepEqual(last(ATTENDANT).buttons, ["Cash", "M-Pesa", "Cancel"]);
  // Two taps at once (a slow network, or WhatsApp sending it twice): one sale.
  const before = sent(ATTENDANT).length;
  await Promise.all([1, 2].map(async (n) => {
    const payload = { object: "whatsapp_business_account", entry: [{ id: "900800700555", changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { display_phone_number: "254700500555", phone_number_id: NUMBER_ID },
      contacts: [{ profile: { name: "Juma" }, wa_id: ATTENDANT }],
      messages: [{ from: ATTENDANT, id: `wamid.tap-${n}-${randomBytes(4).toString("hex")}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "M-Pesa" } }],
    } }] }] };
    const raw = JSON.stringify(payload);
    await fetch(`${BASE}/v1/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}` }, body: raw });
  }));
  await eventually(() => sent(ATTENDANT).length >= before + 2, "both taps answered");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await count(120_000), 1, "one sale for two taps");
  // A tap with nothing waiting: said plainly, nothing saved, no AI.
  assert.match(await whatsapp(ATTENDANT, "Cash"), /There's no sale waiting for a payment, so nothing was saved/);
  // A new sale before the last one's payment: the last one is said to be unsaved.
  await whatsapp(ATTENDANT, "goat ya 170");
  const next = await whatsapp(ATTENDANT, "beef ya 150 cash");
  assert.match(next, /^Not saved, as no payment was chosen: Goat 0\.2 kg × KSh 850 = KSh 170\. Send it again with cash or mpesa if it was sold\./);
  assert.match(next, /Sale: Beef 0\.2 kg × KSh 750 = KSh 150/);
  await whatsapp(ATTENDANT, "NO");
  assert.equal(await count(17_000), 0);
  // Left unanswered until the question runs out: said the next time they write, once.
  await whatsapp(ATTENDANT, "goat ya 255");
  await platform.db.query("update owner_changes set expires_at = now() - interval '1 minute' where status = 'pending' and payload->>'flow' = 'pay'");
  assert.match(await whatsapp(ATTENDANT, "today"), /^Not saved, as no payment was chosen: Goat 0\.3 kg × KSh 850 = KSh 255\./);
  assert.doesNotMatch(await whatsapp(ATTENDANT, "today"), /Not saved/);
});

test("stock through the day: deliveries in any words, \"stock\" after the morning asks which, the shelf checked, two YES taps save once", async () => {
  const day = (await shop("", undefined, tokens.owner, "GET")).body.today as string;
  const view = async () => (await shop(`/days/${day}`, undefined, tokens.owner, "GET")).body;
  const received = async () => (await view()).moves.filter((move: any) => move.kind === "received").length;
  await whatsapp(OWNER, "English");
  // The menu's how-to: examples to copy, said so, and nothing saved.
  const howTo = await whatsapp(OWNER, "Stock in or waste");
  assert.match(howTo, /^How to record stock\. These are examples to copy: nothing is saved until you send one and tap YES\.\n• Stock that came in: "received beef 30"\n/);
  assert.match(howTo, /• Several at once: "received beef 30 goat 10"/);
  assert.match(await whatsapp(ATTENDANT, "Stock in or waste"), /^How to record stock\./);
  assert.doesNotMatch(sent(ATTENDANT).at(-1)!.text, /left"|"stock"/, "the shelf figures are the managers'");
  const start = await received();
  // A delivery of several items, in the owner's own words: no AI, saved on YES.
  assert.match(await whatsapp(OWNER, "new stock beef 10 goat 5"), /Delivery in: Beef 10 kg, Goat 5 kg\./);
  assert.match(await whatsapp(OWNER, "YES"), /^Saved\./);
  assert.match(await whatsapp(OWNER, "goat received 2kg"), /Delivery in: Goat 2 kg\./);
  assert.match(await whatsapp(OWNER, "YES"), /^Saved\./);
  assert.equal(await received(), start + 3);
  // "stock beef 20" with the morning count in: never a second morning count by mistake; asked which it is.
  const opening = (await view()).counts.opening[ids.Beef];
  assert.match(await whatsapp(OWNER, "stock beef 20"), /Beef 20 kg\.\nThis morning's count is already in\. Is this stock that came in, or what's on the shelf now\?\nTo correct this morning's count instead, send: morning beef 20/);
  assert.deepEqual(last(OWNER).buttons, ["Came in", "On the shelf now", "Cancel"]);
  // On the shelf now: checked against the book; nothing saved, and the question closes.
  assert.match(await whatsapp(OWNER, "On the shelf now"), /^Beef: 20 kg (on the shelf, [\d.]+ kg (more|less) than the book's [\d.]+|, just as the book expects)[^\n]*\nNothing was saved\./);
  assert.match(await whatsapp(OWNER, "YES"), /There's nothing waiting/);
  assert.equal((await view()).counts.opening[ids.Beef], opening, "the morning count is as it was");
  // Came in: a delivery, with YES; two taps at once save it once.
  await whatsapp(OWNER, "stock goat 3");
  assert.match(await whatsapp(OWNER, "Came in"), /Delivery in: Goat 3 kg\./);
  const before = sent(OWNER).length;
  await Promise.all([1, 2].map(async (n) => {
    const payload = { object: "whatsapp_business_account", entry: [{ id: "900800700555", changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { display_phone_number: "254700500555", phone_number_id: NUMBER_ID },
      contacts: [{ profile: { name: "Owner" }, wa_id: OWNER }],
      messages: [{ from: OWNER, id: `wamid.yes-${n}-${randomBytes(4).toString("hex")}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "YES" } }],
    } }] }] };
    const raw = JSON.stringify(payload);
    await fetch(`${BASE}/v1/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}` }, body: raw });
  }));
  await eventually(() => sent(OWNER).length >= before + 2, "both taps answered");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await received(), start + 4, "one delivery for two taps");
  // Correcting the morning count is said plainly, with what it was.
  assert.match(await whatsapp(OWNER, "morning beef 40"), /^Correct this morning's count, .*: Beef [\d.]+ → 40 kg\.\nThis replaces what was counted this morning\./);
  assert.match(await whatsapp(OWNER, "NO"), /Cancelled: nothing was changed/);
  // What should be on the shelf: the owner sees it, the attendant counts blind.
  assert.match(await whatsapp(OWNER, "stock iko aje"), /^Stock now, by the book \(what should be on the shelf\):\n• Beef [\d.]+ kg[^\n]*, 10 came in today\n• Goat [\d.]+ kg[^\n]*, 10 came in today/);
  assert.match(await whatsapp(OWNER, "how much beef is left?"), /^Stock now, by the book/);
  const blind = await whatsapp(ATTENDANT, "stock");
  assert.match(blind, /^The stock figures are for the owner and managers\./);
  assert.doesNotMatch(blind, /\d+ kg/);
  assert.match(await whatsapp(ATTENDANT, "beef 5 left"), /^Nothing was saved: what's left is counted when you close\./);
});

test("the chat a real counter had: no thinking out loud, a count in two pieces, part paid, a payment for the sale waiting", async () => {
  const say64 = (text: string) => `TEST:say64 ${Buffer.from(text).toString("base64")}`;
  // The model's own notes never reach them: only the message.
  const cut = await whatsapp(OWNER, say64("The user gave two quantities for Beef (34kg and 6.9kg). Let's ask for the cash counted in the drawer.How much beef is there in all?"));
  assert.equal(cut, "How much beef is there in all?");
  assert.doesNotMatch(cut, /the user|let's/i);
  // Nothing left once the notes go: the shop's own examples, not another shop's.
  const empty = await whatsapp(OWNER, say64("The user is unclear. Let's ask what they mean."));
  assert.match(empty, /^I didn't catch that\. A sale: "beef \d/);
  assert.match(empty, /Stock that came in: "received beef 30"/);

  // A count in two pieces is added up, and the pieces shown.
  const pieces = await whatsapp(OWNER, "morning beef 34kg, and 6.9kg");
  assert.match(pieces, /40\.9 kg/);
  assert.match(await whatsapp(OWNER, "NO"), /Cancelled/);

  // "15 kg, 4000 paid, the rest by Jose": paid now and owed, never all on credit.
  const day = (await shop("", undefined, tokens.owner, "GET")).body.today as string;
  const part = await whatsapp(OWNER, raw64("prepare_shop_sale", { lines: [{ option_id: ids.beef, quantity: 10 }], payment: "cash", paid_now: 4000, customer: "jose" }));
  assert.match(part, /^Sale: Beef 10 kg × KSh 750 = KSh 7,500\.\nTotal KSh 7,500: KSh 4,000 paid now \(cash\), KSh 3,500 on credit to jose\./i);
  assert.doesNotMatch(part, /System said|Gusa/, "the model's line above the summary isn't repeated");
  assert.match(await whatsapp(OWNER, "YES"), /^Saved: KSh 7,500, KSh 4,000 paid and KSh 3,500 on credit to jose\./i);
  const both = (await shop(`/days/${day}`, undefined, tokens.owner, "GET")).body.sales.filter((sale: any) => !sale.voided && (sale.totalMinor === 350_000 || sale.totalMinor === 400_000));
  assert.deepEqual(both.map((sale: any) => [sale.totalMinor, sale.payment]).sort(), [[350_000, "credit"], [400_000, "cash"]]);
  // Part paid, without saying how: asked, not guessed.
  assert.match(await whatsapp(OWNER, raw64("prepare_shop_sale", { lines: [{ option_id: ids.beef, quantity: 10 }], payment: "credit", paid_now: 4000, customer: "Jose" })), /How was the KSh 4,000 paid: cash or M-Pesa\?/);

  // A payment sent while a sale waits for YES: that sale, paid that way, asked again.
  assert.match(await whatsapp(ATTENDANT, "goat 2 cash"), /Total KSh 1,700, cash\./);
  const amended = await whatsapp(ATTENDANT, "credit Mama Njeri");
  assert.match(amended, /Goat 2 kg × KSh 850 = KSh 1,700\.\nTotal KSh 1,700, on credit to Mama Njeri\./);
  assert.match(await whatsapp(ATTENDANT, "NO"), /Cancelled/);

  // A close the model starts with part of it: the rest asked one question at a time, by the book, never the model's own questions.
  const close = await whatsapp(OWNER, raw64("prepare_shop_close", { counts: [{ item_id: ids.Beef, quantity: 10 }] }));
  assert.match(close, /^Closing .+\nNow count the cash in the drawer, the float too\. How many shillings\?/);
  assert.doesNotMatch(close, /System said/);
  // "0ksh": no cash in the drawer is an answer too.
  assert.match(await whatsapp(OWNER, "0ksh"), /the M-Pesa total on today's till statement\?/);
  assert.match(await whatsapp(OWNER, "NO"), /Cancelled: nothing was changed\./);
});
