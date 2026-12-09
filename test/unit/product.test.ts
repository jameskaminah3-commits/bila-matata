// The product's promises, without a database: what each tier is, what the
// Starter tier can't change, what a plan carries, the website's requests and
// starting prices, support's inputs, and the home page's demonstration.

import assert from "node:assert/strict";
import { bookingModules, capabilitiesFromType } from "../../src/capabilities/catalog.ts";
import { platformConnectorFor } from "../../src/connectors/platform/index.ts";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FULL_TIER_SECTIONS } from "../../src/billing/tier-gate.ts";
import { validatePlan } from "../../src/billing/periods.ts";
import { appointmentsConnector } from "../../src/connectors/appointments/index.ts";
import { basicConnector } from "../../src/connectors/basic/index.ts";
import { hospitalityConnector } from "../../src/connectors/hospitality/index.ts";
import { connectorFor } from "../../src/connectors/registry.ts";
import { booksOnTier, chatsOnTier, menuPlanFits, workingType } from "../../src/db/schema.ts";
import { stepsFor } from "../../src/onboarding/tracker.ts";
import { DEMO_INDUSTRIES, DEMO_JS, DEMO_SCENES, renderDemo } from "../../src/studio/demo.ts";
import { readRequest } from "../../src/studio/requests.ts";
import { REQUEST_TOPICS, STUDIO_SERVICES } from "../../src/studio/services.ts";
import { renderStart, renderStartThanks } from "../../src/studio/start-pages.ts";
import { validateMessage, validateNewThread } from "../../src/support/store.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PAGE = { baseUrl: "https://bilamatata.com" };
const text = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");

test("the Menu tier: the page alone, no chat and no bookings, for restaurants, bars and hotels", async () => {
  assert.equal(chatsOnTier("menu"), false);
  assert.equal(chatsOnTier("starter"), true);
  assert.equal(chatsOnTier(undefined), true, "a business from before tiers keeps its chat");
  assert.equal(booksOnTier("menu"), false);
  assert.equal(booksOnTier("starter"), false);
  assert.equal(booksOnTier("full"), true);
  assert.equal(workingType({ businessType: "restaurant", tier: "menu" }), "general");
  assert.equal(await connectorFor({ id: "m1", businessType: "restaurant", tier: "menu" }), basicConnector);
  assert.deepEqual(bookingModules({ businessType: "guesthouse", tier: "menu" }, capabilitiesFromType("guesthouse")), { rooms: false, slotKinds: [] });
  assert.deepEqual(["restaurant", "guesthouse", "general", "salon", "custom"].map((type) => menuPlanFits(type as "general")), [true, true, true, false, false]);
  assert.equal(validatePlan({ id: "menu", name: "Menu", price_minor: 490_000, currency: "KES", tier: "menu" }, true).ok, true);
  const facts = { display_name: "Corner", contact_phone: "+254700000000", about_length: 60, website_url: null, brand_tagline: null, has_logo: true, industry: null, answers: 0, sources: 0, offerings: 0, price_items: 12, payments: false, alert_emails: 0, members: 1, scans: 3, whatsapp: false, calendars: 0, integration_ok: false, previews: 0 };
  const steps = stepsFor({ id: "corner", businessType: "restaurant", tier: "menu", status: "onboarding", allowedOrigins: [] }, facts, "notebook", { printed: true });
  assert.deepEqual(steps.map((step) => [step.id, step.done]), [["profile", true], ["brand", true], ["catalogue", true], ["reach", true], ["walkthrough", false], ["printed", true], ["live", false]]);
  assert.ok(!steps.some((step) => /Zaina/.test(step.label)), "no Zaina steps on the Menu plan");
});

test("on Starter a business works as a general one, whatever it sells; on Full as what it is", async () => {
  assert.equal(workingType({ businessType: "salon", tier: "starter" }), "general");
  assert.equal(workingType({ businessType: "restaurant", tier: "starter" }), "general");
  assert.equal(workingType({ businessType: "guesthouse", tier: "starter" }), "general");
  assert.equal(workingType({ businessType: "salon", tier: "full" }), "salon");
  assert.equal(workingType({ businessType: "general", tier: "starter" }), "general");
  assert.equal(workingType({ businessType: "custom", tier: "starter" }), "custom");
  assert.equal(workingType({ businessType: "salon" }), "salon", "a business from before tiers keeps what it had");

  // So Zaina has no booking tools on Starter: she answers, quotes the price list and takes leads.
  assert.equal(await connectorFor({ id: "s1", businessType: "salon", tier: "starter" }), basicConnector);
  assert.equal(await connectorFor({ id: "s2", businessType: "guesthouse", tier: "starter" }), basicConnector);
  // On Full, what it books follows its capabilities: until it chooses, those of its type.
  assert.equal(platformConnectorFor(bookingModules({ businessType: "salon", tier: "full" }, capabilitiesFromType("salon"))), appointmentsConnector);
  assert.equal(platformConnectorFor(bookingModules({ businessType: "guesthouse", tier: "full" }, capabilitiesFromType("guesthouse"))), hospitalityConnector);
  const starterTools = basicConnector.toolDeclarations().map((tool) => tool.name);
  for (const tool of ["check_times", "create_appointment", "create_booking", "check_availability"]) assert.ok(!starterTools.includes(tool), tool);
  assert.ok(starterTools.includes("create_lead"));
});

test("the Starter tier can't change rooms, services, bookings, payments or calendars", () => {
  for (const section of ["bookings", "offerings", "resources", "slots", "schedule", "calendars", "booking-settings", "payments", "quote"]) assert.ok(FULL_TIER_SECTIONS.has(section), section);
  // What every tier has stays open.
  for (const section of ["sessions", "leads", "prices", "knowledge", "settings", "members", "support", "billing", "reports", "operations"]) assert.ok(!FULL_TIER_SECTIONS.has(section), section);
});

test("a plan carries its tier and its one-off set-up fee", () => {
  const plan = validatePlan({ id: "starter", name: "Starter Sales Concierge", price_minor: 670_000, currency: "KES", tier: "starter", setup_fee_minor: 1_000_000 }, true);
  assert.ok(plan.ok);
  assert.equal(plan.value.tier, "starter");
  assert.equal(plan.value.setupFeeMinor, 1_000_000);
  assert.equal(validatePlan({ tier: "premium" }, false).ok, false);
  assert.equal(validatePlan({ setup_fee_minor: -1 }, false).ok, false);
  assert.equal(validatePlan({ setup_fee_minor: 10.5 }, false).ok, false);
  assert.ok(validatePlan({ tier: "full", setup_fee_minor: 0 }, false).ok);
});

test("the website's starting prices are the ones on the studio's price list", () => {
  assert.deepEqual(STUDIO_SERVICES.map((service) => [service.id, service.fromMinor]), [["software", 2_500_000], ["automation", 1_500_000], ["data", 1_000_000], ["research", 500_000]]);
  const seeded = readFileSync(path.join(REPO, "migrations", "0017_tiers_support_services.sql"), "utf8");
  for (const [name, amount] of [["Website and mobile app development", 2500000], ["AI automation and workflow systems", 1500000], ["Data analysis and business intelligence", 1000000], ["Strategic research and professional writing", 500000]] as const) {
    assert.match(seeded, new RegExp(`'Studio services', '${name}', '[^']+', ${amount}, 'KES', 'and up'`), name);
  }
  assert.deepEqual(REQUEST_TOPICS.map((topic) => topic.id), ["zaina_starter", "zaina_full", "zaina_system", "menu_plan", "software", "automation", "data", "research", "other"]);
});

test("a request needs a name, a way to reach the person, what they want and a few words about it", () => {
  const good = readRequest({ name: "  Amina   Yusuf ", business: "Pwani Traders", phone: "+254 700 000 111", email: "", service: "software", details: "A five-page company website with M-Pesa payments." });
  assert.deepEqual(good.problems, {});
  assert.deepEqual(good.value, { name: "Amina Yusuf", business: "Pwani Traders", phone: "+254 700 000 111", email: "", topic: "software", details: "A five-page company website with M-Pesa payments." });
  assert.deepEqual(readRequest({ name: "Amina", email: "Amina@Example.com", service: "zaina_full", details: "Zaina for my salon please." }).problems, {}, "an email alone is enough");
  const bad = readRequest({ name: "", phone: "", email: "", service: "something", details: "hi" });
  assert.deepEqual(Object.keys(bad.problems).sort(), ["details", "name", "phone", "topic"]);
  assert.ok(readRequest({ name: "A B", phone: "12", service: "data", details: "Sales analysis for 2026." }).problems.phone);
  assert.ok(readRequest({ name: "A B", email: "not-an-email", service: "data", details: "Sales analysis for 2026." }).problems.email);
  // Long input is cut, never refused or passed on whole.
  assert.equal(readRequest({ name: "x".repeat(500), phone: "+254700000111", service: "other", details: "y".repeat(5000) }).value.details.length, 2000);
});

test("the booking page says what the service starts from, keeps what was typed, and marks what's wrong", () => {
  const empty = { name: "", business: "", phone: "", email: "", topic: "software", details: "" };
  const page = renderStart(PAGE, { request: empty, problems: {} });
  const words = text(page);
  assert.match(words, /Book a free consultation/);
  assert.match(words, /Website & Mobile App Development starts from KES 25,000\. Your exact price comes in a free written quote, before you pay anything\./);
  assert.match(page, /<option value="software" selected>/);
  assert.match(page, /<form class="panel" method="post" action="\/start" novalidate>/);
  assert.match(words, /We reply within one working day/);
  assert.match(text(renderStart(PAGE, { request: { ...empty, topic: "zaina_full" }, problems: {} })), /Get Zaina for your business/);

  const typed = { name: "<b>Amina</b>", business: "", phone: "", email: "", topic: "data", details: "x" };
  const wrong = renderStart(PAGE, { request: typed, problems: readRequest({ ...typed, service: "data" }).problems });
  assert.ok(wrong.includes("&lt;b&gt;Amina&lt;/b&gt;") && !wrong.includes("<b>Amina</b>"), "what was typed comes back escaped");
  assert.match(text(wrong), /Give a WhatsApp or phone number, or an email, so we can reach you\./);
  assert.match(wrong, /<meta name="robots" content="noindex">/);
  assert.match(text(renderStartThanks(PAGE, "research")), /You asked about Strategic Research & Professional Writing\./);
  assert.doesNotMatch(renderStartThanks(PAGE, "<script>"), /<script>alert|You asked about/);
});

test("support takes a subject and a message, and nothing oversized", () => {
  const good = validateNewThread({ subject: "  Wrong   price for delivery ", topic: "problem", message: "Zaina said KSh 500.\r\nIt is KSh 1,500." });
  assert.ok(good.ok);
  assert.deepEqual(good.value, { subject: "Wrong price for delivery", topic: "problem", message: "Zaina said KSh 500.\nIt is KSh 1,500." });
  assert.ok(validateNewThread({ subject: "Hello there", message: "A question" }).ok, "the topic is a question unless said");
  assert.equal(validateNewThread({ subject: "Hi", message: "x" }).ok, false);
  assert.equal(validateNewThread({ subject: "Subject", topic: "gossip", message: "x" }).ok, false);
  assert.equal(validateNewThread({ subject: "Subject", message: "" }).ok, false);
  assert.equal(validateNewThread({ subject: "Subject", message: "x".repeat(5001) }).ok, false);
  assert.equal(validateMessage({ message: "  Thanks!  " }), "Thanks!");
  assert.equal(validateMessage({ message: "   " }), null);
  assert.equal(validateMessage({}), null);
});

test("the demonstration shows four kinds of business, each from the guest's side and the owner's, all in the page, and says it's a demonstration", () => {
  const html = renderDemo();
  const words = text(html);
  assert.deepEqual(DEMO_INDUSTRIES.map((industry) => industry.tab), ["Restaurant & Club", "Hotel & Stays", "Salon & Clinic", "Shop & Wholesale"]);
  assert.deepEqual(DEMO_SCENES.map((scene) => [scene.id, scene.side, scene.plan]), [
    ["restaurant", "guest", "Full"], ["restaurant-owner", "owner", "Starter and Full"],
    ["hotel", "guest", "Full"], ["hotel-owner", "owner", "Starter and Full"],
    ["salon", "guest", "Full"], ["salon-owner", "owner", "Starter and Full"],
    ["shop", "guest", "Full"], ["shop-owner", "owner", "Starter and Full"],
  ]);
  for (const scene of DEMO_SCENES) {
    const block = new RegExp(`<div class="demo-scene" id="demo-${scene.id}"[\\s\\S]*?(?=<div class="demo-scene"|<p class="fine demo-fine">)`).exec(html)![0];
    // Every step is in the HTML, in order, so the page is complete without script; both sides are there.
    const marks = [...block.matchAll(/data-at="(\d+)"/g)].map((match) => Number(match[1]));
    assert.deepEqual([...new Set(marks)].sort((a, b) => a - b), Array.from({ length: scene.steps }, (_, index) => index), scene.id);
    assert.match(block, scene.side === "guest" ? /What your customer sees/ : /What you see on WhatsApp/, scene.id);
    assert.match(block, /What Zaina is doing/);
    assert.ok(block.includes('class="bubble them"') && block.includes('class="bubble zaina"'), scene.id);
    assert.ok(block.includes('class="demo-alert"') && block.includes('class="demo-record"'), scene.id);
    assert.match(block, new RegExp(`data-industry="${scene.industry}" data-side="${scene.side}"`));
    // Only the conversation's last status shows without script.
    assert.equal((block.match(/<span class="demo-chip (ok|warn|info)" data-at="\d+" data-wait="\d+">/g) ?? []).length, 1, scene.id);
    // Each kind of business offers the same roleplay on the studio's real WhatsApp, typed and ready.
    const industry = DEMO_INDUSTRIES.find((entry) => entry.id === scene.industry)!;
    const link = /<a class="btn btn-primary" href="([^"]+)" target="_blank" rel="noopener">Try this roleplay on your real WhatsApp<\/a>/.exec(block)!;
    assert.ok(link, scene.id);
    const url = new URL(link[1].replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
    assert.equal(`${url.origin}${url.pathname}`, "https://wa.me/254752860756");
    assert.equal(url.searchParams.get("text"), industry.roleplay);
    assert.match(industry.roleplay, /^Hi Zaina, I'd like to try the roleplay for my .+ My business is called $/);
    if (scene.side === "guest") {
      // The guest browses (a card of dishes, rooms, services or stock), books or orders, and asks a question at any hour.
      assert.match(block, /<span class="demo-card"><span><b>/, scene.id);
      assert.match(block, /<span class="demo-kind">(Order|Booking)<\/span>/, scene.id);
    } else {
      // The owner sends a change on WhatsApp, it waits for YES, and the team alert arrives on WhatsApp for free.
      assert.match(block, /Reply YES to apply, or NO to cancel\./, scene.id);
      assert.match(block, /class="bubble them"[^>]*>YES<\/p>/, scene.id);
      assert.match(block, /class="bubble wa-alert"[^>]*><small class="demo-who"><svg[\s\S]*?<\/svg>Team alert on WhatsApp · free<\/small>/, scene.id);
      assert.match(block, /free: both messaged the business number in the last 24 hours/, scene.id);
      assert.match(block, /<span class="demo-kind">Change from WhatsApp<\/span>/, scene.id);
    }
  }
  // The guest and owner switch, and the industry tabs, name each scene; the calculator's industry buttons still find their tab.
  assert.match(html, /data-demo-mode="guest" aria-pressed="true">Guest experience</);
  assert.match(html, /data-demo-mode="owner" aria-pressed="false">Owner control &amp; alerts</);
  for (const id of ["hotel", "salon", "restaurant", "shop"]) assert.match(html, new RegExp(`data-demo-tab="${id}"`));
  // Zaina in the demonstration does what the real one does: she says when she doesn't know.
  assert.match(words, /so I'll let them confirm rather than guess\./);
  assert.match(words, /A demonstration with example businesses: the names, prices and times are examples\./);
  // Hotels and stays are a target industry now; tours, safaris, car hire and travel agencies still are not.
  assert.doesNotMatch(words, /paystack|testimonial|guarantee|meta\b|\b(tours?|safaris?|car hire|holidays?|travel\w*)\b/i);
  // The sums are the ones the tools would do.
  assert.match(words, /3 nights it is KSh 42,000 in total/);
  assert.match(words, /Pay KSh 12,600/);
  assert.match(words, /KSh 3,900 in total/);
  assert.match(words, /the total is KSh 22,800/);
  // Each scene names the role Zaina holds there, and shows her face in the chat.
  assert.match(html, /Zaina · Guest experience host/);
  assert.ok((html.match(/class="chat-face"/g) ?? []).length >= DEMO_SCENES.length, "her face heads every conversation");
  // Nothing inline: the page's policy allows only its own script and styles.
  assert.doesNotMatch(html, / style="| on[a-z]+="|<script/);
  assert.doesNotMatch(DEMO_JS, /innerHTML|eval\(|setAttribute\("style"/);
});
