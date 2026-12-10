// The studio's own Zaina in Live Roleplay Mode (src/studio/roleplay.ts): only for the studio's business, with the website's prices.
import assert from "node:assert/strict";
import test from "node:test";
import { STUDIO } from "../../src/studio/brand.ts";
import { MENU_PLAN, PLANS } from "../../src/studio/plans.ts";
import { studioExtras, studioZainaPrompt } from "../../src/studio/roleplay.ts";

test("Live Roleplay Mode: name and kind first, 2–3 turns as their receptionist, the owner's YES, the free alert, then the plans at the website's prices", () => {
  const prompt = studioZainaPrompt();
  // Real clients first: questions answered from the knowledge, account problems passed to the team, never guessed.
  assert.match(prompt, /Treat everyone as a real client or a real prospect/);
  assert.match(prompt, /walk them through it step by step from the client help guide/);
  assert.match(prompt, /you can't see or change anyone's account, so never guess about it/);
  // The roleplay only when asked for: a real question naming an industry is answered, not turned into a roleplay.
  assert.match(prompt, /LIVE ROLEPLAY MODE: only when someone asks to test or try you, asks for a demo or a roleplay, or says yes when you offer one/);
  assert.match(prompt, /even one that names their business or industry, is answered first and never turned into a roleplay/);
  assert.match(prompt, /never to an existing client with a problem/);
  assert.match(prompt, /ask in one short message for their business's name and what kind of business it is/);
  assert.match(prompt, /Play 2 or 3 turns as THEIR business's own receptionist/);
  assert.match(prompt, /Roleplay · Zaina at/);
  assert.match(prompt, /say nothing changes until they reply YES/);
  assert.match(prompt, /free while each teammate has messaged the business's number in the last 24 hours/);
  // The plans as the page shows them, from the same numbers.
  assert.equal(MENU_PLAN.monthlyMinor, 490_000);
  assert.deepEqual(PLANS.map((plan) => plan.monthlyMinor), [670_000, 1_100_000]);
  assert.match(prompt, /the Menu plan, KES 4,900 a month/);
  assert.match(prompt, /Starter, KES 6,700 a month/);
  assert.match(prompt, /Full, KES 11,000 a month/);
  assert.match(prompt, /https:\/\/bilamatata\.com\/start/);
  // A pretend customer is never saved as a booking, order or lead.
  assert.match(prompt, /Never create a booking, an order, a payment link or a lead for the pretend customer/);
  assert.match(prompt, /\+254 752 860756/);
  assert.doesNotMatch(prompt, /\bmeta\b|paystack/i);
});

test("only the studio's own Zaina gets it: every other business's Zaina is told nothing", async () => {
  assert.equal((await studioExtras({ id: STUDIO.businessId })).prompt, studioZainaPrompt());
  assert.deepEqual(await studioExtras({ id: "tapas-gold" }), {});
  assert.deepEqual(await studioExtras({ id: "kibanda" }), {});
});

test("the studio's knowledge has a client help guide that agrees with the dashboard and both numbers", async () => {
  const { readFileSync } = await import("node:fs");
  const guide = readFileSync(new URL("../../knowledge/bilamatata/help-for-clients.md", import.meta.url), "utf8");
  for (const words of ["Add a person", "Link my WhatsApp number", "Send me a test alert", "replying **ON**", "Add many photos", "Choose from earlier pictures", "Match them", "Put the pictures back", "QR code & link", "Print-shop PDF", "Plan & billing", "https://bilamatata.com/pay"]) {
    assert.ok(guide.includes(words), words);
  }
  assert.match(guide, /WhatsApp: \+254 752 860756/);
  assert.match(guide, /Call: \+254 707 255 598/);
  // Nothing about one client: no business names from the platform, no private numbers.
  assert.doesNotMatch(guide, /tapas|kibanda|\b07\d{8}\b|paystack|\bmeta\b/i);
});
