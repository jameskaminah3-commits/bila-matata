// Signing in for an app store's review (src/staff/two-step.ts, platform route
// review-sign-in): a demo business's own owner signs in without the emailed code,
// only when an admin opens it, only for that kind of account, and only until its date.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { apiFor, eventually, PASSWORD, startPlatform, type Api, type Platform } from "./harness.ts";

const PORT = 5139;
const BASE = `http://127.0.0.1:${PORT}`;
let platform: Platform;
let api: Api;
let ops = "";
type Email = { to: string[]; subject: string; text: string };
const emails = () => platform.log("emails") as Email[];

async function post(path: string, body: unknown) {
  const response = await fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) as any };
}
async function codeFor(email: string, after: number): Promise<string> {
  const sent = await eventually(() => emails().slice(after).reverse().find((entry) => entry.to.includes(email) && /sign-in code/.test(entry.subject)), "the code arrives");
  return /^(\d{6}) is your/.exec(sent.subject)![1];
}
const signIn = (email: string) => post("/v1/staff/login", { email, password: PASSWORD });
const review = (business: string, body: unknown, token = ops) => api("PUT", `/v1/platform/businesses/${business}/review-sign-in`, body, token);

before(async () => {
  platform = await startPlatform({ port: PORT, env: { PUBLIC_BASE_URL: BASE, SIGN_IN_CODES: "on", RESEND_API_KEY: "re_scripted", ALERT_FROM_EMAIL: "Bila Matata <hello@bilamatata.example>" } });
  api = apiFor(platform.base);
  platform.cli("create-staff.ts", ["--email", "ops@example.com", "--name", "Ops", "--platform-admin"], { STAFF_PASSWORD: PASSWORD });
  const first = await signIn("ops@example.com");
  ops = (await post("/v1/staff/login/verify", { challenge: first.body.challenge, code: await codeFor("ops@example.com", 0) })).body.token;
  for (const [id, name, owner] of [["demo", "Bila Matata Demo", "reviewer@example.com"], ["other", "Other Grill", "other@example.com"]]) {
    const created = await api("POST", "/v1/platform/businesses", { id, name, tier: "full", business_type: "restaurant", allowed_origins: [], owner: { email: owner, name: "Owner", password: PASSWORD } }, ops);
    assert.equal(created.status, 201, JSON.stringify(created.body));
  }
  // An agent on the demo, and an owner of both: neither may be a review account.
  for (const [business, email, role] of [["demo", "agent@example.com", "agent"], ["demo", "both@example.com", "owner"], ["other", "both@example.com", "owner"]]) {
    assert.equal((await api("POST", `/v1/staff/businesses/${business}/members`, { email, name: "Someone", password: PASSWORD, role }, ops)).status, 201);
  }
});

after(async () => {
  await platform?.stop();
});

test("the review account signs in without the code only once an admin opens it, on both sign-in routes", async () => {
  assert.equal((await signIn("reviewer@example.com")).status, 202, "the code, as for everyone");
  const opened = await review("demo", { email: "Reviewer@example.com", days: 14 });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const days = (Date.parse(opened.body.until) - Date.now()) / 86_400_000;
  assert.ok(days > 13.9 && days <= 14, String(days));
  const signedIn = await signIn("reviewer@example.com");
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  assert.ok(signedIn.body.token);
  assert.deepEqual(signedIn.body.businesses.map((business: any) => business.businessId ?? business.business_id ?? business.id), ["demo"]);
  const dashboard = await post("/v1/console/session", { email: "reviewer@example.com", password: PASSWORD });
  assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
  assert.notEqual(dashboard.body?.code_required, true);
  // The admins see it on the business's row.
  const row = (await api("GET", "/v1/platform/overview", undefined, ops)).body.businesses.find((business: any) => business.id === "demo");
  assert.equal(row.review_sign_in.email, "reviewer@example.com");
  // Still only its own business.
  assert.equal((await api("GET", "/v1/staff/businesses/other/price-list", undefined, signedIn.body.token)).status, 404);
});

test("only an admin opens it, only for the one owner of this one business, never an admin, for 7 to 30 days", async () => {
  const owner = (await post("/v1/staff/login", { email: "other@example.com", password: PASSWORD }));
  assert.equal(owner.status, 202);
  const ownerToken = (await post("/v1/staff/login/verify", { challenge: owner.body.challenge, code: await codeFor("other@example.com", 0) })).body.token;
  assert.equal((await review("other", { email: "other@example.com", days: 30 }, ownerToken)).status, 403, "a business can't open its own");
  assert.equal((await review("demo", { email: "agent@example.com", days: 7 })).body.error, "not_review_account");
  assert.equal((await review("demo", { email: "both@example.com", days: 7 })).body.error, "not_review_account", "an owner of another business too");
  assert.equal((await review("other", { email: "reviewer@example.com", days: 7 })).body.error, "not_review_account", "not this business's");
  assert.equal((await review("demo", { email: "ops@example.com", days: 7 })).body.error, "admin_account");
  assert.equal((await review("demo", { email: "nobody@example.com", days: 7 })).status, 404);
  for (const days of [1, 3, 31, 365, "14", null]) assert.equal((await review("demo", { email: "reviewer@example.com", days })).status, 400, String(days));
  assert.equal((await signIn("agent@example.com")).status, 202);
});

test("it lapses by itself, and turning it off brings the code back at once", async () => {
  assert.equal((await review("demo", { email: "reviewer@example.com", days: 7 })).status, 200);
  assert.equal((await signIn("reviewer@example.com")).status, 200);
  await platform.db.query("update staff_users set review_sign_in_until = now() - interval '1 minute' where email = 'reviewer@example.com'");
  assert.equal((await signIn("reviewer@example.com")).status, 202, "lapsed");
  assert.equal((await api("GET", "/v1/platform/overview", undefined, ops)).body.businesses.find((business: any) => business.id === "demo").review_sign_in, null);
  assert.equal((await review("demo", { email: "reviewer@example.com", days: 7 })).status, 200);
  assert.equal((await review("demo", { email: "reviewer@example.com", days: 0 })).body.until, null);
  assert.equal((await signIn("reviewer@example.com")).status, 202, "off");
});
