// End-to-end: a Starter restaurant's orders. Passed to the team, a chat's
// order is one lead and one alert, however often the customer adds to it,
// titled as an order (not "something you don't list"). With "call to order"
// set, Zaina tells customers the number to call and the till to pay first,
// and the reply keeps them. Removing a notification address, or switching a
// person's alert emails off, stops their emails from the next alert. Each
// business's numbers are its own: never another business's.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { apiFor, eventually, PASSWORD, startPlatform, type Api, type Platform } from "./harness.ts";

const PORT = 5149;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = "https://bustani.example";

let platform: Platform;
let api: Api;
let owner: string;
const staff = (method: string, route: string, body?: unknown) => api(method, `/v1/staff/businesses/bistro${route}`, body, owner);
const b64 = (text: string) => Buffer.from(text).toString("base64");
const raw64 = (tool: string, args: Record<string, unknown>) => `TEST:raw64 ${tool} ${b64(JSON.stringify(args))}`;
type Email = { to: string[]; subject: string; text: string };
const emails = () => platform.log("emails") as Email[];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function login(email: string) {
  const response = await api("POST", "/v1/staff/login", { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.token as string;
}
async function openChat(business = "bistro") {
  const opened = await fetch(`${BASE}/v1/sessions`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ business }) });
  return await opened.json() as { token: string; session_id: string };
}
async function say(chat: { token: string }, message: string) {
  const response = await fetch(`${BASE}/v1/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${chat.token}`, origin: ORIGIN }, body: JSON.stringify({ message }) });
  const body = await response.json() as any;
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.reply as string;
}
const told = async (words: string, business = "bistro") => (await say(await openChat(business), `TEST:has64 ${b64(words)}`)) === "yes";
const leadsOf = async (sessionId: string) => ((await staff("GET", "/leads")).body.leads as any[]).filter((lead) => lead.sessionId === sessionId);

before(async () => {
  platform = await startPlatform({ port: PORT, env: { PUBLIC_BASE_URL: BASE, RESEND_API_KEY: "re_scripted", ALERT_FROM_EMAIL: "alerts@zaina.example" } });
  api = apiFor(platform.base);
  platform.cli("create-staff.ts", ["--email", "ops@example.com", "--name", "Ops", "--platform-admin"], { STAFF_PASSWORD: PASSWORD });
  const ops = await login("ops@example.com");
  const created = await api("POST", "/v1/platform/businesses", { id: "bistro", name: "Bustani Bistro", tier: "starter", business_type: "restaurant", allowed_origins: [ORIGIN], owner: { email: "owner@example.com", name: "Owner", password: PASSWORD } }, ops);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  owner = await login("owner@example.com");
  // As Tapas did: orders and delivery switched on (Settings → What you offer).
  const offered = await staff("PUT", "/capabilities", { enabled: ["tables", "orders"] });
  assert.equal(offered.status, 200, JSON.stringify(offered.body));
  for (const email of ["kitchen@example.com", "old-manager@example.com"]) {
    const added = await staff("POST", "/notification-emails", { email });
    assert.equal(added.status, 201, JSON.stringify(added.body));
  }
});

after(async () => {
  await platform?.stop();
});

test("on Starter, orders aren't taken in the chat, and Zaina passes each chat's order on once", async () => {
  const offer = await staff("GET", "/capabilities");
  assert.ok(offer.body.enabled.includes("orders"));
  assert.equal(offer.body.books.orders, false);
  assert.ok(await told('Orders and delivery: arranged by the team. Quote only prices get_prices gives'));
  assert.ok(await told('pass it on once (pass_request_to_team, about "order")'));
});

test("a chat's order is one lead and one alert, titled as an order", async () => {
  const chat = await openChat();
  await say(chat, "I'm Wanjiku, 0711 222 333. A T-Bone Steak to Bustani Apartments 4B please");
  await say(chat, raw64("pass_request_to_team", { about: "order", name: "Wanjiku", phone: "0711 222 333", request: "T-Bone Steak delivered to Bustani Apartments 4B" }));
  const first = await eventually(() => {
    const found = emails().filter((email) => /An order to arrange/.test(email.subject));
    return found.length ? found : null;
  }, "the team hears of the order");
  assert.ok(first.every((email) => !/something you don't list/.test(email.subject)));
  const sent = emails().length;
  const reply = await say(chat, raw64("pass_request_to_team", { about: "order", name: "Wanjiku", phone: "0711 222 333", request: "Half Kienyeji Chicken too, to Bustani Apartments 4B" }));
  assert.ok(reply.length > 0);
  await sleep(1500);
  assert.equal(emails().length, sent, "the second message updates the lead without another email");
  const leads = await leadsOf(chat.session_id);
  assert.equal(leads.length, 1, JSON.stringify(leads));
  assert.equal(leads[0].interest, "Half Kienyeji Chicken too, to Bustani Apartments 4B");
  assert.match(leads[0].notes ?? "", /Earlier in this chat: T-Bone Steak delivered to Bustani Apartments 4B/);

  // Leaving details twice is one lead, and one alert, too.
  const other = await openChat();
  await say(other, "Otieno here, 0722 333 444");
  const before = emails().length;
  await say(other, raw64("create_lead", { name: "Otieno", phone: "0722 333 444", interest: "Takeaway nyama choma" }));
  await eventually(() => emails().length > before || null, "the first details reach the team");
  await sleep(300);
  const afterFirst = emails().length;
  await say(other, raw64("create_lead", { name: "Otieno", phone: "0722 333 444", interest: "Takeaway nyama choma for four" }));
  await sleep(1500);
  assert.equal(emails().length, afterFirst);
  assert.equal((await leadsOf(other.session_id)).length, 1);

  // Something else in the same chat (an order after leaving details) is its own lead, and the team hears of it.
  await say(other, raw64("pass_request_to_team", { about: "order", name: "Otieno", phone: "0722 333 444", request: "Two T-Bone Steaks delivered to Bustani Apartments 2A" }));
  await eventually(() => emails().find((email) => /An order to arrange/.test(email.subject) && /Two T-Bone Steaks/.test(email.text)), "the order reaches the team too");
  const both = await leadsOf(other.session_id);
  assert.equal(both.length, 2, JSON.stringify(both));
  assert.equal(both.find((lead) => lead.kind === "lead").interest, "Takeaway nyama choma for four", "the first lead keeps its own request");

  // A request type the tool doesn't know is titled plainly, never with an object's own names.
  const odd = await openChat();
  await say(odd, "Baraka, 0744 555 666");
  await say(odd, raw64("pass_request_to_team", { about: "constructor", name: "Baraka", phone: "0744 555 666", request: "A table for twelve on the terrace" }));
  const plain = await eventually(() => emails().find((email) => /A table for twelve/.test(email.text)), "the request reaches the team");
  assert.match(plain.subject, /\] A customer request$/);
});

test("a removed address, and a person who switched alert emails off, get nothing more", async () => {
  const listed = await staff("GET", "/notification-emails");
  const old = (listed.body.recipients as any[]).find((row) => row.email === "old-manager@example.com");
  assert.ok(old, JSON.stringify(listed.body));
  assert.equal((await staff("DELETE", `/notification-emails/${old.id}`)).status, 200);
  assert.equal((await api("PATCH", "/v1/staff/businesses/bistro/members/me", { alert_email: false }, owner)).status, 200);

  const chat = await openChat();
  await say(chat, "Achieng, 0733 444 555");
  await say(chat, raw64("pass_request_to_team", { about: "unlisted", name: "Achieng", phone: "0733 444 555", request: "A birthday cake with candles" }));
  const sent = await eventually(() => {
    const found = emails().filter((email) => /A request for something you don't list/.test(email.subject));
    return found.length ? found : null;
  }, "the request reaches the team");
  await sleep(800);
  const to = emails().filter((email) => /A request for something you don't list/.test(email.subject)).flatMap((email) => email.to);
  assert.deepEqual(to, ["kitchen@example.com"], JSON.stringify(sent.map((email) => email.to)));
});

test("with call to order, Zaina gives the number and the till, and the reply keeps them", async () => {
  const bad = await staff("PATCH", "/settings", { callToOrder: { phone: "call us", upfront: true, note: null } });
  assert.equal(bad.status, 400);
  assert.equal((await staff("PATCH", "/settings", { venuePayment: { till: "123456", paybill: null, account: null, name: "BUSTANI BISTRO" } })).status, 200);
  const saved = await staff("PATCH", "/settings", { callToOrder: { phone: "0712 345 678", upfront: true, note: "We deliver within Wang'uru for KSh 100." } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.settings.callToOrder, { phone: "0712 345 678", upfront: true, note: "We deliver within Wang'uru for KSh 100." });

  assert.ok(await told("Orders and delivery: by phone, not in this chat."));
  assert.ok(await told("call 0712 345 678 to place the order, and pay before it's sent out by M-Pesa Till 123456 (BUSTANI BISTRO)."));
  assert.ok(await told(`Their own words: "We deliver within Wang'uru for KSh 100."`));
  assert.ok(!(await told("about \"order\"). If they add to it")), "the pass-on rule is replaced");

  const reply = await say(await openChat(), `TEST:say64 ${b64("The T-Bone Steak is on the menu. To order, call 0712 345 678 and pay by M-Pesa Till 123456 before it's sent out.")}`);
  assert.match(reply, /0712 345 678/);
  assert.match(reply, /123456/);

  // With no number of its own and only a number shown on the page, that's the one she gives, and the reply keeps it.
  assert.equal((await staff("PATCH", "/settings", { contactPhone: null, contactPhoneDisplay: "0700 555 666", callToOrder: { phone: null, upfront: false, note: null } })).status, 200);
  assert.ok(await told("call 0700 555 666 to place the order."));
  assert.match(await say(await openChat(), `TEST:say64 ${b64("To order, call 0700 555 666.")}`), /0700 555 666/);

  // Switched off, she passes orders on again.
  assert.equal((await staff("PATCH", "/settings", { callToOrder: null })).status, 200);
  assert.ok(await told("Orders and delivery: arranged by the team."));
});

test("each business gives its own number and till, never another business's", async () => {
  const ops = await login("ops@example.com");
  const created = await api("POST", "/v1/platform/businesses", { id: "kibanda", name: "Kibanda Grill", tier: "starter", business_type: "restaurant", allowed_origins: [ORIGIN], owner: { email: "kibanda@example.com", name: "Owner", password: PASSWORD } }, ops);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const other = await login("kibanda@example.com");
  const theirs = (method: string, route: string, body?: unknown) => api(method, `/v1/staff/businesses/kibanda${route}`, body, other);
  assert.equal((await theirs("PUT", "/capabilities", { enabled: ["orders"] })).status, 200);
  assert.equal((await theirs("PATCH", "/settings", { venuePayment: { till: "654321", paybill: null, account: null, name: "KIBANDA GRILL" }, callToOrder: { phone: "0799 888 777", upfront: true, note: null } })).status, 200);
  assert.equal((await staff("PATCH", "/settings", { venuePayment: { till: "123456", paybill: null, account: null, name: "BUSTANI BISTRO" }, callToOrder: { phone: "0712 345 678", upfront: true, note: null } })).status, 200);

  // Each is told its own number and till only.
  assert.ok(await told("call 0712 345 678 to place the order, and pay before it's sent out by M-Pesa Till 123456 (BUSTANI BISTRO)."));
  assert.ok(await told("call 0799 888 777 to place the order, and pay before it's sent out by M-Pesa Till 654321 (KIBANDA GRILL).", "kibanda"));
  assert.ok(!(await told("0799 888 777")), "Bustani's chat never hears Kibanda's number");
  assert.ok(!(await told("654321")), "or Kibanda's till");
  assert.ok(!(await told("0712 345 678", "kibanda")), "and the other way round");

  // Even if a reply named the other business's number or till, it's taken out; its own stay.
  const mixed = "To order, call 0712 345 678 or 0799 888 777, and pay Till 123456 or Till 654321.";
  const bistroReply = await say(await openChat(), `TEST:say64 ${b64(mixed)}`);
  assert.match(bistroReply, /0712 345 678/);
  assert.match(bistroReply, /123456/);
  assert.doesNotMatch(bistroReply, /0799 888 777|654321/);
  const kibandaReply = await say(await openChat("kibanda"), `TEST:say64 ${b64(mixed)}`);
  assert.match(kibandaReply, /0799 888 777/);
  assert.match(kibandaReply, /654321/);
  assert.doesNotMatch(kibandaReply, /0712 345 678|123456/);
});
