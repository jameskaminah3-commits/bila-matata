// The studio's Zaina in a client's dashboard (src/studio/client-help.ts): help that
// knows the signed-in business, prepares changes that only a tap applies, and can't
// be pointed at another business, by its words or by another chat's id.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { apiFor, PASSWORD, startPlatform, type Api, type Platform } from "./harness.ts";

const PORT = 5137;
const BASE = `http://127.0.0.1:${PORT}`;
let platform: Platform;
let api: Api;
const tokens: Record<string, string> = {};
const b64 = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64");
const raw64 = (tool: string, args: Record<string, unknown>) => `TEST:raw64 ${tool} ${b64(args)}`;
const has = (phrase: string) => `TEST:has64 ${b64(phrase)}`;
const help = (business: string, message: string, session?: string, token = tokens[business]) =>
  api("POST", `/v1/staff/businesses/${business}/help-chat`, { message, ...(session ? { session_id: session } : {}) }, token);

async function login(email: string) {
  const response = await api("POST", "/v1/staff/login", { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.token as string;
}

before(async () => {
  platform = await startPlatform({ port: PORT, env: { PUBLIC_BASE_URL: BASE } });
  api = apiFor(platform.base);
  platform.cli("create-staff.ts", ["--email", "ops@example.com", "--name", "Ops", "--platform-admin"], { STAFF_PASSWORD: PASSWORD });
  const ops = await login("ops@example.com");
  for (const [id, name] of [["mama", "Mama Grill"], ["rival", "Rival Lounge"]]) {
    const created = await api("POST", "/v1/platform/businesses", { id, name, tier: "full", business_type: "restaurant", allowed_origins: [`https://${id}.example`], owner: { email: `${id}@example.com`, name: `Owner ${name}`, password: PASSWORD } }, ops);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    tokens[id] = await login(`${id}@example.com`);
  }
  assert.equal((await api("POST", "/v1/staff/businesses/mama/members", { email: "waiter@example.com", name: "Wanjiku Waiter", password: PASSWORD, role: "agent" }, tokens.mama)).status, 201);
  tokens.waiter = await login("waiter@example.com");
  for (const item of [{ name: "Chips", price: "150" }, { name: "Nyama choma", price: "1200" }]) assert.equal((await api("POST", "/v1/staff/businesses/mama/price-list", item, tokens.mama)).status, 201);
  assert.equal((await api("POST", "/v1/staff/businesses/rival/price-list", { name: "Secret cocktail", price: "999" }, tokens.rival)).status, 201);
});

after(async () => {
  await platform?.stop();
});

test("she knows the signed-in business (and only it), with its own counts, and no customer lists", async () => {
  const first = await help("mama", has('SIGNED-IN CLIENT (this chat is inside Mama Grill\'s dashboard'));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.reply, "yes");
  const session = first.body.session_id as string;
  assert.equal((await help("mama", has("2 items in 1 section; 2 without a photo"), session)).body.reply, "yes");
  assert.equal((await help("mama", has("1 agent"), session)).body.reply, "yes");
  assert.equal((await help("mama", has("Rival Lounge"), session)).body.reply, "no", "nothing about another business");
  assert.equal((await help("mama", has("Secret cocktail"), session)).body.reply, "no");
  const tools = (await help("mama", "TEST:whoami", session)).body.reply as string;
  assert.match(tools, /propose_action/);
  assert.match(tools, /prepare_price_change/);
  assert.match(tools, /find_items/);
  assert.doesNotMatch(tools, /list_orders/, "no customer names");
});

test("a change is only prepared: it happens when the manager taps Apply, once, and never for someone else", async () => {
  const items = (await api("GET", "/v1/staff/businesses/mama/price-list", undefined, tokens.mama)).body.items as any[];
  const chips = items.find((item) => item.name === "Chips");
  const asked = await help("mama", raw64("prepare_price_change", { item_id: chips.id, price: 180 }));
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const [action] = asked.body.actions;
  assert.equal(action.kind, "owner_change");
  assert.match(action.summary, /Chips/);
  // Prepared, not done.
  assert.equal((await api("GET", "/v1/staff/businesses/mama/price-list", undefined, tokens.mama)).body.items.find((item: any) => item.id === chips.id).price, 150);
  // Not by an agent, not by another business's owner.
  assert.equal((await api("POST", `/v1/staff/businesses/mama/owner-changes/${action.id}/apply`, {}, tokens.waiter)).status, 403);
  assert.equal((await api("POST", `/v1/staff/businesses/mama/owner-changes/${action.id}/apply`, {}, tokens.rival)).status, 404, "not even told the business exists");
  assert.equal((await api("POST", `/v1/staff/businesses/rival/owner-changes/${action.id}/apply`, {}, tokens.rival)).status, 409);
  // The manager taps Apply: done, once.
  const applied = await api("POST", `/v1/staff/businesses/mama/owner-changes/${action.id}/apply`, {}, tokens.mama);
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.match(applied.body.message, /Chips is now KSh 180/);
  assert.equal((await api("GET", "/v1/staff/businesses/mama/price-list", undefined, tokens.mama)).body.items.find((item: any) => item.id === chips.id).price, 180);
  assert.equal((await api("POST", `/v1/staff/businesses/mama/owner-changes/${action.id}/apply`, {}, tokens.mama)).status, 409, "once");
  // An agent can't even prepare one: she says who can.
  const agentAsked = await help("mama", raw64("prepare_price_change", { item_id: chips.id, price: 1 }), undefined, tokens.waiter);
  assert.equal(agentAsked.status, 200);
  assert.deepEqual(agentAsked.body.actions, []);
});

test("buttons come only from a fixed list, and each is an ordinary request with the person's own rights", async () => {
  const page = await help("mama", raw64("propose_action", { action: "open_page", page: "qr" }));
  assert.deepEqual(page.body.actions, [{ kind: "open_page", page: "qr", label: "QR code & link", path: "settings/door" }]);
  const link = await help("mama", raw64("propose_action", { action: "open_page", page: "https://evil.example" }));
  assert.deepEqual(link.body.actions, [], "no link the model writes");
  const team = await help("mama", raw64("propose_action", { action: "contact_team", topic: "billing", subject: "Invoice question", message: "Is my December invoice paid?" }));
  assert.deepEqual(team.body.actions, [{ kind: "contact_team", subject: "Invoice question", topic: "billing", message: "Is my December invoice paid?" }]);
  // Nothing was sent until the button is tapped.
  assert.deepEqual((await api("GET", "/v1/staff/businesses/mama/support", undefined, tokens.mama)).body.threads, []);
});

test("a chat can't be taken over: another business (or person) using its id gets a chat of its own, knowing only itself", async () => {
  const mine = (await help("mama", "Hello")).body.session_id as string;
  const theirs = await help("rival", has("Mama Grill"), mine);
  assert.equal(theirs.status, 200);
  assert.notEqual(theirs.body.session_id, mine);
  assert.equal(theirs.body.reply, "no");
  assert.equal((await help("rival", has("Rival Lounge"), theirs.body.session_id)).body.reply, "yes");
  const waiters = await help("mama", "Hello", mine, tokens.waiter);
  assert.notEqual(waiters.body.session_id, mine, "the same business, another person: their own chat");
  // Not a member: no help chat at all (and not even told the business exists).
  assert.equal((await api("POST", "/v1/staff/businesses/mama/help-chat", { message: "Hi" }, tokens.rival)).status, 404);
});

test("on the studio's public chat (its website and WhatsApp) she knows no account and has none of these tools", async () => {
  const opened = await fetch(`${BASE}/v1/sessions`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.9.0.1", origin: BASE }, body: JSON.stringify({ business: "bilamatata" }) });
  assert.equal(opened.status, 201, await opened.clone().text());
  const chat = await opened.json() as any;
  const say = async (message: string) => ((await (await fetch(`${BASE}/v1/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${chat.token}`, "x-forwarded-for": "10.9.0.1", origin: BASE }, body: JSON.stringify({ message }) })).json()) as any).reply as string;
  assert.equal(await say(has("SIGNED-IN CLIENT")), "no");
  assert.equal(await say(has("LIVE ROLEPLAY MODE")), "yes");
  const tools = await say("TEST:whoami");
  assert.doesNotMatch(tools, /propose_action|prepare_price_change/);
});

test("someone removed from the team loses what she knew about the business at once", async () => {
  const session = (await help("mama", "Hello", undefined, tokens.waiter)).body.session_id as string;
  const members = (await api("GET", "/v1/staff/businesses/mama/members", undefined, tokens.mama)).body.members as any[];
  const waiter = members.find((member) => member.email === "waiter@example.com");
  assert.ok(waiter, JSON.stringify(members));
  const removed = await api("DELETE", `/v1/staff/businesses/mama/members/${waiter.userId}`, undefined, tokens.mama);
  assert.ok(removed.status < 300, JSON.stringify(removed.body));
  assert.equal((await help("mama", "Hello", session, tokens.waiter)).status, 404);
});

test("she offers each person only what their role can see and do in the dashboard: no figures or changes below a manager", async () => {
  assert.equal((await api("POST", "/v1/staff/businesses/rival/members", { email: "viewer@example.com", name: "Vera Viewer", password: PASSWORD, role: "viewer" }, tokens.rival)).status, 201);
  const viewer = await login("viewer@example.com");
  const managerTools = (await help("rival", "TEST:whoami")).body.reply as string;
  assert.match(managerTools, /business_numbers/);
  const viewerTools = (await help("rival", "TEST:whoami", undefined, viewer)).body.reply as string;
  assert.doesNotMatch(viewerTools, /business_numbers|prepare_/, "no revenue, no changes");
  assert.match(viewerTools, /find_items/);
  // A button the role can't use is never offered.
  assert.deepEqual((await help("rival", raw64("propose_action", { action: "whatsapp_test" }), undefined, viewer)).body.actions, []);
  assert.deepEqual((await help("rival", raw64("propose_action", { action: "put_pictures_back" }), undefined, viewer)).body.actions, []);
  assert.equal((await help("rival", raw64("propose_action", { action: "email_alerts_on" }), undefined, viewer)).body.actions[0].kind, "email_alerts");
});

test("a help chat is never left with a person the client can't hear: back to Zaina, with a button to send it to the team", async () => {
  const handed = await help("mama", "TEST:escalate");
  assert.equal(handed.status, 200, JSON.stringify(handed.body));
  // In hours or out of them (a callback): the same, and never a request for a number or email they've already given.
  assert.equal(handed.body.reply, "This one needs the Bila Matata team. Tap below to send it to them: they reply here, under Help & support (Monday to Saturday, 8 am to 6 pm).");
  assert.deepEqual(handed.body.actions.at(-1), { kind: "contact_team", subject: "Help needed", topic: "question", message: "TEST:escalate" });
  const next = await help("mama", has("SIGNED-IN CLIENT"), handed.body.session_id);
  assert.equal(next.body.status, "ok");
  assert.equal(next.body.reply, "yes", "Zaina still answers in the same chat");
});

test("the daily AI allowance: only the platform's admins set it, within its range, and the overview shows it", async () => {
  const ops = await login("ops@example.com");
  const set = await api("PATCH", "/v1/platform/businesses/bilamatata", { daily_token_cap: 20_000_000 }, ops);
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.daily_token_cap, 20_000_000);
  const overview = await api("GET", "/v1/platform/overview", undefined, ops);
  assert.equal(overview.body.businesses.find((business: any) => business.id === "bilamatata").daily_token_cap, 20_000_000);
  assert.equal((await platform.db.query("select daily_token_cap from businesses where id = 'bilamatata'")).rows[0].daily_token_cap, "20000000");
  // Never unlimited, never a typo's worth.
  for (const bad of [null, 0, 99_999, 1.5, "5000000", 2_000_000_000]) {
    assert.equal((await api("PATCH", "/v1/platform/businesses/bilamatata", { daily_token_cap: bad }, ops)).status, 400, String(bad));
  }
  // A business's own owner can't raise it, for themselves or anyone.
  assert.ok([401, 403, 404].includes((await api("PATCH", "/v1/platform/businesses/mama", { daily_token_cap: 900_000_000 }, tokens.mama)).status));
  assert.equal((await platform.db.query("select daily_token_cap from businesses where id = 'mama'")).rows[0].daily_token_cap, "5000000");
  // Changing the allowance leaves the business as it was.
  assert.equal(set.body.status, "active");
});
