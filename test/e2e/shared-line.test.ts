// test/e2e/shared-line.test.ts
//
// Bila Matata's own WhatsApp as a business's team line (migration 0060):
// a butchery without its own number links its attendant and owner to the
// studio's number; their messages reach the butchery's shop book, never the
// studio's chat or team; replies and alerts come from the studio's number,
// headed with the butchery's name; someone on both teams switches; and when
// the butchery connects its own number, that one takes over, nobody links again.

import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { apiFor, eventually, PASSWORD, startPlatform, type Api, type Platform } from "./harness.ts";

const PORT = 5147;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_SECRET = "shared-line-app-secret";
const STUDIO_NUMBER = "100200300777";
const OWN_NUMBER = "100200300778";
const OWNER = "254700777111";
const ATTENDANT = "254700777222";
const STRANGER = "254700777333";

let platform: Platform;
let api: Api;
const tokens: Record<string, string> = {};
const sent = (to: string) => platform.log("whatsapp").filter((entry) => entry.to === to && (entry.kind === "text" || entry.kind === "interactive"));
const last = (to: string) => sent(to).at(-1)!;

let counter = 0;
/** A message to one of the numbers; resolves with what was sent back, and from which number. */
async function whatsapp(from: string, body: string, numberId = STUDIO_NUMBER): Promise<string> {
  counter += 1;
  const before = sent(from).length;
  const payload = { object: "whatsapp_business_account", entry: [{ id: "900800700777", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { display_phone_number: "254700500777", phone_number_id: numberId },
    contacts: [{ profile: { name: "Someone" }, wa_id: from }],
    messages: [{ from, id: `wamid.l-${counter}-${randomBytes(4).toString("hex")}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }],
  } }] }] };
  const raw = JSON.stringify(payload);
  const response = await fetch(`${BASE}/v1/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}` }, body: raw });
  assert.equal(response.status, 200);
  await eventually(() => sent(from).length > before, `a reply to ${from}`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  return sent(from).slice(before).map((entry) => entry.text).join("\n");
}

async function login(email: string) {
  const response = await api("POST", "/v1/staff/login", { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.token as string;
}
const tetrak = (method: string, path: string, body?: unknown, token = tokens.owner) => api(method, `/v1/staff/businesses/tetrak${path}`, body, token);
const codeFor = async (business: string, token: string) => (await api("POST", `/v1/staff/businesses/${business}/my-whatsapp`, {}, token)).body.code as string;

before(async () => {
  platform = await startPlatform({ port: PORT, env: { PUBLIC_BASE_URL: BASE, WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: "verify-token-for-tests-777", WHATSAPP_BATCH_MS: "0" } });
  api = apiFor(platform.base);
  platform.cli("create-staff.ts", ["--email", "ops@example.com", "--name", "Ops", "--platform-admin"], { STAFF_PASSWORD: PASSWORD });
  tokens.ops = await login("ops@example.com");
  // The studio's own number, connected like any business's.
  assert.equal((await api("PUT", "/v1/staff/businesses/bilamatata/whatsapp", { phone_number_id: STUDIO_NUMBER, waba_id: "900800700777", access_token: "EAAG-test-token-0000000000" }, tokens.ops)).status, 200);
  // A butchery, no WhatsApp of its own; its owner also on the studio's team.
  assert.equal((await api("POST", "/v1/platform/businesses", { id: "tetrak", name: "Tetrak Butchery", tier: "full", business_type: "general", owner: { email: "boss@example.com", name: "Boss", password: PASSWORD } }, tokens.ops)).status, 201);
  tokens.owner = await login("boss@example.com");
  assert.equal((await tetrak("POST", "/members", { email: "otieno@example.com", name: "Otieno", password: PASSWORD, role: "agent" })).status, 201);
  tokens.otieno = await login("otieno@example.com");
  assert.equal((await api("POST", "/v1/staff/businesses/bilamatata/members", { email: "boss@example.com", name: "Boss", role: "owner" }, tokens.ops)).status, 201);
  // The shop book, set up the butchery's way.
  assert.equal((await api("PATCH", "/v1/platform/businesses/tetrak/shop-book", { enabled: true }, tokens.ops)).status, 200);
  const pork = (await tetrak("POST", "/shop/items", { name: "Pork", unit: "kg", cost: 400 })).body.id;
  for (const [kind, price] of [["retail", 550], ["wholesale", 400], ["cooked", 650]] as const) {
    assert.equal((await tetrak("POST", "/shop/options", { name: "Pork", kind, unit: "kg", price, stock_item_id: pork })).status, 201);
  }
});

after(async () => {
  await platform?.stop();
});

test("without the line, a business with no number can't link; only an admin gives it the line", async () => {
  assert.equal((await tetrak("POST", "/my-whatsapp", {}, tokens.otieno)).body.error, "whatsapp_not_connected");
  assert.equal((await api("PUT", "/v1/platform/businesses/tetrak/whatsapp-line", { on: true }, tokens.owner)).status, 403, "not the business's own owner");
  assert.equal((await api("PUT", "/v1/platform/businesses/bilamatata/whatsapp-line", { on: true }, tokens.ops)).status, 409, "never the studio itself");
  assert.equal((await api("PUT", "/v1/platform/businesses/tetrak/whatsapp-line", { on: true }, tokens.ops)).status, 200);
  const listed = (await api("GET", "/v1/platform/overview", undefined, tokens.ops)).body.businesses.find((business: any) => business.id === "tetrak");
  assert.equal(listed.whatsapp_line, true);
  const view = (await tetrak("POST", "/my-whatsapp", {}, tokens.otieno)).body;
  assert.equal(view.shared_line, true);
  assert.equal(view.whatsapp_connected, true);
  assert.match(view.business_number, /\+254/);
});

test("the attendant links on Bila Matata's number, and keeps the butchery's book there: every reply headed with its name", async () => {
  const linked = await whatsapp(ATTENDANT, `LINK ${await codeFor("tetrak", tokens.otieno)}`);
  assert.match(linked, /^\*Tetrak Butchery\*\nKaribu, Otieno! Linked\. This number now keeps Tetrak Butchery's shop book with Zaina\./);
  assert.match(linked, /This is Bila Matata's WhatsApp, which Tetrak Butchery uses for now: what you send here goes to Tetrak Butchery only\./);
  assert.equal(last(ATTENDANT).phoneNumberId, STUDIO_NUMBER);
  assert.match(await whatsapp(ATTENDANT, "MENU"), /^\*Tetrak Butchery\*\n/);
  const asked = await whatsapp(ATTENDANT, "100ksh cooked pork");
  assert.match(asked, /^\*Tetrak Butchery\*\nSale: Pork \(cooked\) 0\.154 kg × KSh 650 = KSh 100\./);
  assert.deepEqual(last(ATTENDANT).buttons, ["Cash", "M-Pesa", "Cancel"]);
  // A customer came before the morning count: saved, with a reminder to count.
  const saved = await whatsapp(ATTENDANT, "Cash");
  assert.match(saved, /^\*Tetrak Butchery\*\nSaved: KSh 100\./);
  assert.match(saved, /The morning count isn't done yet: send MORNING when you can, and count what's on the shelf then\. I'll add back what's been sold\./);
  assert.match(await whatsapp(ATTENDANT, "pork wholesale 10 cash"), /Pork \(wholesale\) 10 kg × KSh 400 = KSh 4,000/);
  assert.match(await whatsapp(ATTENDANT, "YES"), /Saved: KSh 4,000\./);
  // The late count is the shelf now: the morning is worked back (9.846 + 0.154 + 10 = 20).
  assert.match(await whatsapp(ATTENDANT, "MORNING"), /Sales are already in today's book, so count what's on the shelf now: I'll add back what's been sold since the morning\.\nHow much Pork do you have, in kg\?/);
  assert.match(await whatsapp(ATTENDANT, "9.846"), /Morning count, .*: Pork 9\.846 kg\./);
  assert.match(await whatsapp(ATTENDANT, "YES"), /Morning count saved\. Sales had started, so what's been sold since was added back: Pork 9\.846 → 20 kg this morning\./);
  assert.equal((await tetrak("GET", "/shop")).body.day.counts.opening[(await tetrak("GET", "/shop")).body.items[0].id], 20);
  // In the butchery's book, and nowhere in the studio's: no chat, no team messages.
  const day = (await tetrak("GET", "/shop")).body.day;
  assert.deepEqual(day.sales.map((sale: any) => sale.totalMinor).sort(), [10_000, 400_000]);
  assert.equal((await platform.db.query("select count(*)::int as n from chat_sessions where business_id = 'bilamatata' and customer_address = $1", [ATTENDANT])).rows[0].n, 0);
  assert.equal((await platform.db.query("select count(*)::int as n from owner_messages where business_id = 'bilamatata'")).rows[0].n, 0);
});

test("anyone else writing to Bila Matata's number is still the studio's customer", async () => {
  const reply = await whatsapp(STRANGER, "TEST:whoami");
  assert.doesNotMatch(reply, /Tetrak Butchery|shop book/);
  assert.equal((await platform.db.query("select count(*)::int as n from chat_sessions where business_id = 'bilamatata' and customer_address = $1", [STRANGER])).rows[0].n, 1);
});

test("a code that would fit both teams links nobody", async () => {
  await codeFor("tetrak", tokens.owner);
  await codeFor("bilamatata", tokens.owner);
  await platform.db.query("update staff_whatsapp set link_code = '424242' where user_id = (select id from staff_users where email = 'boss@example.com')");
  assert.match(await whatsapp(OWNER, "LINK 424242"), /That code isn't valid or has expired/);
  assert.equal((await platform.db.query("select count(*)::int as n from staff_whatsapp where address = $1", [OWNER])).rows[0].n, 0);
});

test("the owner on both teams: the one linked last answers, SWITCH changes it, and each reply says which", async () => {
  assert.match(await whatsapp(OWNER, `LINK ${await codeFor("bilamatata", tokens.owner)}`), /Linked\. This number now manages Bila Matata/);
  const linked = await whatsapp(OWNER, `LINK ${await codeFor("tetrak", tokens.owner)}`);
  assert.match(linked, /^\*Tetrak Butchery\*\nKaribu, Boss! Linked\./);
  assert.match(linked, /send SWITCH to change business/);
  assert.match(await whatsapp(OWNER, "today"), /^\*Tetrak Butchery\*\n/);
  await whatsapp(OWNER, "SWITCH");
  assert.equal(last(OWNER).kind, "interactive");
  assert.deepEqual(last(OWNER).rows, ["Tetrak Butchery", "Bila Matata"]);
  assert.match(await whatsapp(OWNER, "Bila Matata"), /^\*Bila Matata\*\nNow on Bila Matata\./);
  assert.match(await whatsapp(OWNER, "TEST:whoami"), /^\*Bila Matata\*\n/, "the studio's own team assistant, headed too");
  assert.match(await whatsapp(OWNER, "Tetrak Butchery"), /Now on Tetrak Butchery/);
  // The butchery's alerts reach the owner from Bila Matata's number.
  assert.match(await whatsapp(OWNER, "ON"), /WhatsApp alerts for Tetrak Butchery are on/);
  assert.equal((await tetrak("POST", "/my-whatsapp/test-alert", {})).status, 200);
  await eventually(() => sent(OWNER).some((entry) => entry.phoneNumberId === STUDIO_NUMBER && /Tetrak Butchery/.test(entry.text ?? "") && /A test alert/.test(entry.text ?? "")), "the test alert, from the studio's number");
});

test("the line taken away: the attendant is just the studio's customer there; given back, linked as before", async () => {
  assert.equal((await api("PUT", "/v1/platform/businesses/tetrak/whatsapp-line", { on: false }, tokens.ops)).status, 200);
  assert.doesNotMatch(await whatsapp(ATTENDANT, "TEST:whoami"), /^\*Tetrak Butchery\*|shop_/);
  assert.equal((await platform.db.query("select count(*)::int as n from chat_sessions where business_id = 'bilamatata' and customer_address = $1", [ATTENDANT])).rows[0].n, 1);
  assert.equal((await api("PUT", "/v1/platform/businesses/tetrak/whatsapp-line", { on: true }, tokens.ops)).status, 200);
  assert.match(await whatsapp(ATTENDANT, "MENU"), /^\*Tetrak Butchery\*\n/);
});

test("an attendant with no email joins by scanning a code: only from their own phone, and only a manager hands it out", async () => {
  const WANJIRU = "254700777444";
  // An attendant can't add people.
  assert.equal((await tetrak("POST", "/team/whatsapp", { name: "Wanjiru" }, tokens.otieno)).status, 403);
  const added = await tetrak("POST", "/team/whatsapp", { name: "  Wanjiru   Achieng " });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const join = added.body;
  assert.equal(join.name, "Wanjiru Achieng");
  assert.match(join.message, /^LINK \d{6}$/);
  // The QR opens WhatsApp to the line's number with the message written.
  assert.match(join.link, /^https:\/\/wa\.me\/\d{9,15}\?text=LINK%20\d{6}$/);
  assert.ok(join.link.endsWith(encodeURIComponent(join.message)) && join.business_number && join.shared_line);
  assert.match(join.qr_svg, /^<svg/);
  assert.ok(Date.parse(join.expires_at) - Date.now() > 23 * 3_600_000, "good for a day");
  const member = async (userId: string) => (await tetrak("GET", "/members")).body.members.find((entry: any) => entry.userId === userId);
  const her = await member(join.user_id);
  assert.deepEqual([her.role, her.email, her.whatsappOnly, her.whatsappLinked], ["agent", null, true, false]);

  // The owner trying it on their own phone, already theirs here: kept, and the code still works.
  assert.match(await whatsapp(OWNER, join.message), /This WhatsApp number is already Boss's at Tetrak Butchery, so it wasn't changed\. The code still works: send it from the new person's own phone/);
  // Her own phone: joined, welcomed, and keeping the book.
  assert.match(await whatsapp(WANJIRU, join.message), /Karibu, Wanjiru! Linked\. This number now keeps Tetrak Butchery's shop book/);
  assert.equal((await member(join.user_id)).whatsappLinked, true);
  const boss = (await tetrak("GET", "/members")).body.members.find((entry: any) => entry.name === "Boss");
  assert.equal(boss.whatsappLinked, true, "the owner's own number is still theirs");
  assert.match(await whatsapp(WANJIRU, "pork 1 cash"), /Pork \(retail\) 1 kg × KSh 550/);
  assert.match(await whatsapp(WANJIRU, "YES"), /Saved: KSh 550\./);

  // No email and no sign-in: never reached, or promoted, by an address.
  const email = (await platform.db.query("select email from staff_users where id = $1", [join.user_id])).rows[0].email as string;
  assert.match(email, /^wa-[0-9a-f]{20}@whatsapp\.invalid$/);
  assert.equal((await tetrak("POST", "/members", { email, role: "manager" })).status, 400);
  assert.notEqual((await api("POST", "/v1/staff/login", { email, password: PASSWORD })).status, 200);
  // Only for someone below: not the owner's own number, and not by an attendant.
  assert.equal((await tetrak("POST", `/team/${boss.userId}/whatsapp-code`)).status, 403);
  assert.equal((await tetrak("POST", `/team/${join.user_id}/whatsapp-code`, undefined, tokens.otieno)).status, 403);
  assert.equal((await tetrak("DELETE", `/team/${join.user_id}/whatsapp`, undefined, tokens.otieno)).status, 403);

  // A lost phone: unlinked, and a new code for the new one.
  assert.equal((await tetrak("DELETE", `/team/${join.user_id}/whatsapp`)).status, 200);
  assert.equal((await member(join.user_id)).whatsappLinked, false);
  const again = await tetrak("POST", `/team/${join.user_id}/whatsapp-code`);
  assert.equal(again.status, 201);
  assert.match(again.body.message, /^LINK \d{6}$/);
  // Off the team: their number is let go too.
  assert.equal((await tetrak("DELETE", `/members/${join.user_id}`)).status, 200);
  assert.equal((await platform.db.query("select count(*)::int as n from staff_whatsapp where user_id = $1", [join.user_id])).rows[0].n, 0);
});

test("the butchery connects its own number: that one takes over, nobody links again, and the old line points there", async () => {
  assert.equal((await api("PUT", "/v1/staff/businesses/tetrak/whatsapp", { phone_number_id: OWN_NUMBER, waba_id: "900800700778", access_token: "EAAG-test-token-0000000000" }, tokens.ops)).status, 200);
  assert.match(await whatsapp(ATTENDANT, "MENU"), /now has its own WhatsApp number: \+254 700 123 456\. Please send your messages there; your number is already linked/);
  const menu = await whatsapp(ATTENDANT, "MENU", OWN_NUMBER);
  assert.doesNotMatch(menu, /^\*Tetrak Butchery\*/, "its own number: no heading needed");
  assert.equal(last(ATTENDANT).phoneNumberId, OWN_NUMBER);
  assert.match(await whatsapp(ATTENDANT, "100ksh cooked pork", OWN_NUMBER), /Pork \(cooked\) 0\.154 kg/);
  assert.equal((await tetrak("GET", "/my-whatsapp", undefined, tokens.otieno)).body.shared_line, false);
  // The owner, on both teams: only the studio is left on the studio's number.
  assert.doesNotMatch(await whatsapp(OWNER, "TEST:whoami"), /^\*/, "one team here now: no heading");
});

test("an admin who isn't on the team gets no code, and a link that would reach nobody is undone and said", async () => {
  // An admin opens any business, but its WhatsApp only knows its team: no code to send.
  const refused = await api("POST", "/v1/staff/businesses/tetrak/my-whatsapp", {}, tokens.ops);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "not_on_team");
  assert.equal((await api("GET", "/v1/staff/businesses/tetrak/my-whatsapp", undefined, tokens.ops)).body.on_team, false);
  assert.equal((await tetrak("GET", "/my-whatsapp")).body.on_team, true);
  // A code made before this check: the link is undone at once, and the reply says why.
  const ADMIN = "254700777444";
  await platform.db.query(
    `insert into staff_whatsapp (business_id, user_id, link_code, link_expires_at) select 'tetrak', id, '515151', now() + interval '10 minutes' from staff_users where email = 'ops@example.com'
     on conflict (business_id, user_id) do update set link_code = excluded.link_code, link_expires_at = excluded.link_expires_at`);
  assert.match(await whatsapp(ADMIN, "LINK 515151", OWN_NUMBER), /That code is from an account that isn't on Tetrak Butchery's team, so this number wasn't linked\. Add yourself under Team/);
  assert.equal((await platform.db.query("select count(*)::int as n from staff_whatsapp where address = $1", [ADMIN])).rows[0].n, 0);
});
