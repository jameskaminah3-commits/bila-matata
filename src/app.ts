// src/app.ts
//
// The HTTP app and the service's start-up: database, migrations check,
// routes and the background jobs (unclaimed handoffs, retention, rate-limit
// counters, bookings and payments, calendars, billing).

import compression from "compression";
import { ensureWebPushKeys } from "./platform/platform-state.ts";
import { isIP } from "node:net";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Server } from "node:http";
import { GoogleGenAI } from "@google/genai";
import type { PlatformConfig } from "./config.ts";
import { anyAllowedOrigins, setBusinessAddressBase, setExtraAllowedOrigins, setFrontDoorOrigins, setOwnSiteOrigins } from "./businesses/registry.ts";
import { loadSecretKeys, setSecretKeys } from "./businesses/secrets.ts";
import type { WhatsappContext } from "./channels/whatsapp/context.ts";
import { registerWhatsappRoutes, WEBHOOK_PATH } from "./channels/whatsapp/routes.ts";
import { setWhatsappRuntime } from "./channels/whatsapp/runtime.ts";
import { sweepWhatsapp } from "./channels/whatsapp/worker.ts";
import { configureHandoffs, sweepUnclaimedHandoffs } from "./conversations/handoff.ts";
import { deleteExpiredConversations } from "./conversations/retention.ts";
import { registerStaffConversationRoutes } from "./conversations/staff-routes.ts";
import { configureTeamAlerts, sweepAlertWindows } from "./conversations/team-alerts.ts";
import { registerConsoleRoutes } from "./console/routes.ts";
import { describeDatabaseUrl } from "./db/connection.ts";
import { assertAppRole, closePlatformDb, explainConnectionError, initPlatformDb, ownerPool } from "./db/platform-db.ts";
import { migrate, pendingMigrations } from "./db/migrate.ts";
import type { EngineOptions } from "./engine/agent.ts";
import { normalizeOrigin } from "./gateway/origin.ts";
import { KNOWLEDGE_PATH, registerKnowledgeRoutes } from "./knowledge/routes.ts";
import { registerShopRoutes } from "./shop/routes.ts";
import { syncAllOnline } from "./shop/online.ts";
import { remindOpenDays } from "./shop/reminders.ts";
import { PRICE_LIST_PATH, registerPriceListRoutes } from "./prices/routes.ts";
import { pruneRateLimitCounters } from "./gateway/rate-limit.ts";
import { registerGatewayRoutes } from "./gateway/routes.ts";
import { registerPlatformRoutes } from "./platform/routes.ts";
import { registerStaffAccountRoutes } from "./staff/routes.ts";
import { expireHolds } from "./booking/bookings.ts";
import { configureBookingNotices } from "./booking/notices.ts";
import { registerSlotRoutes } from "./booking/slot-routes.ts";
import { registerBookingRoutes } from "./booking/staff-routes.ts";
import { configurePayments, sweepPendingPayments } from "./payments/checkout.ts";
import { configureGoogle } from "./calendars/google.ts";
import { configureMailer } from "./platform/mailer.ts";
import { registerSignupRoutes } from "./signup/routes.ts";
import { registerOnboardingRoutes } from "./onboarding/routes.ts";
import { registerCalendarRoutes } from "./calendars/routes.ts";
import { configureCalendarSync, syncAllCalendars } from "./calendars/sync.ts";
import { PAYMENT_WEBHOOK_PATH, registerPaymentRoutes } from "./payments/routes.ts";
import { configureBilling } from "./billing/config.ts";
import { sweepInvoicePayments } from "./billing/payments.ts";
import { planStep, registerBillingRoutes } from "./billing/routes.ts";
import { sweepBilling } from "./billing/store.ts";
import { setPlanCheck } from "./onboarding/checklist.ts";
import { fullTierOnly } from "./billing/tier-gate.ts";
import { registerSupportRoutes } from "./support/routes.ts";
import { registerNotificationRoutes } from "./notifications/routes.ts";
import { registerFrontDoorRoutes } from "./frontdoor/routes.ts";
import { businessOfHost, isKeptHost } from "./frontdoor/subdomains.ts";
import { forgetDoorCatalogue } from "./frontdoor/catalogue.ts";
import { registerCardRoutes } from "./cards/routes.ts";
import { registerInterviewRoutes } from "./onboarding/interview-routes.ts";
import { registerCapabilityRoutes } from "./capabilities/routes.ts";
import { registerPolicyExtras } from "./capabilities/policies.ts";
import { registerDescribeRoutes } from "./onboarding/describe-routes.ts";
import { registerOneTapRoutes } from "./booking/one-tap.ts";
import { registerMarkFullRoutes } from "./booking/mark-full.ts";
import { registerLeadExtras, sweepCallbacks } from "./leads/extra-tools.ts";
import { registerIntegrationRoutes } from "./integrations/routes.ts";
import { registerReviewRoutes } from "./review/routes.ts";
import { registerOnboardingTrackerRoutes } from "./onboarding/tracker.ts";
import { registerGoogleSignInRoutes } from "./staff/google-sign-in.ts";
import { pruneSignInRecords } from "./staff/two-step.ts";
import { jobFinished, jobStarted, monitorHealth, registerHealthRoutes } from "./ops/health.ts";
import { registerIntegrationExtras } from "./integrations/tools.ts";
import { syncWebsites } from "./knowledge/website-import.ts";
import { STUDIO } from "./studio/brand.ts";
import { configureStudioPay, sweepStudio } from "./studio/pay.ts";
import { registerStudioRoutes } from "./studio/routes.ts";
import { registerWidgetInstallRoutes } from "./widget/routes.ts";
import { registerOrderExtras } from "./orders/tool.ts";
import { expireOrders } from "./orders/store.ts";
import { tellOrderCustomer } from "./orders/notices.ts";
import { registerOrderRoutes } from "./orders/routes.ts";
import { registerCustomerRoutes } from "./customers/routes.ts";
import { registerCustomerExtras } from "./customers/tool.ts";
import { linkCustomers } from "./customers/store.ts";
import { registerPerformanceRoutes } from "./reports/performance-routes.ts";
import { registerOwnerRoutes } from "./owner/routes.ts";
import { registerWhatsOnRoutes } from "./whats-on/routes.ts";
import { registerPlaceKnowledge } from "./whats-on/knowledge.ts";
import { registerOutreachRoutes } from "./outreach/routes.ts";
import { registerOutreachExtras } from "./outreach/tool.ts";
import { registerSpotExtras } from "./frontdoor/spot.ts";
import { registerStayExtras } from "./frontdoor/stay.ts";
import { registerStudioExtras } from "./studio/roleplay.ts";
import { registerClientHelpExtras, registerClientHelpRoutes } from "./studio/client-help.ts";
import { runOutreach } from "./outreach/jobs.ts";
import { sendMonthlyReports } from "./reports/performance.ts";
import { syncFeeds } from "./prices/feed.ts";

/** Browsers may call the API from any website a business allows. */
function cors() {
  return async (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header("origin");
    if (origin) {
      try {
        const allowed = (await anyAllowedOrigins()).map(normalizeOrigin);
        if (allowed.includes(normalizeOrigin(origin))) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Vary", "Origin");
          res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, x-zaina-currency");
          res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
          res.setHeader("Access-Control-Max-Age", "600");
        }
      } catch (error) {
        return next(error);
      }
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}

/** The WhatsApp channel, when the platform's Meta app is configured. */
export function whatsappContextFor(config: PlatformConfig, engine: EngineOptions): WhatsappContext | null {
  return config.whatsapp
    ? { whatsapp: config.whatsapp, engine, sessionSecret: config.sessionTokenSecret, limits: config.rateLimits }
    : null;
}

export function createApp(config: PlatformConfig, engine: EngineOptions, whatsapp: WhatsappContext | null = whatsappContextFor(config, engine)): Express {
  // Zaina knows the menu at a glance and what's on, in every chat.
  registerPlaceKnowledge();
  configureTeamAlerts(config);
  configureHandoffs(config);
  configureBookingNotices({ publicBaseUrl: config.publicBaseUrl, alertEmail: config.alertEmail });
  configurePayments({ publicBaseUrl: config.publicBaseUrl, platformPaystackKey: config.platformPaystackKey });
  configureGoogle(config.google && config.publicBaseUrl
    ? { ...config.google, redirectUri: `${config.publicBaseUrl}/v1/calendar/google/callback`, stateSecret: config.sessionTokenSecret }
    : null);
  configureCalendarSync({ publicBaseUrl: config.publicBaseUrl });
  configureMailer(config.alertEmail);
  configureBilling({
    graceDays: config.billingGraceDays,
    publicBaseUrl: config.publicBaseUrl,
    platformPaystackKey: config.platformPaystackKey,
    paymentInstructions: config.billingPaymentInstructions,
  });
  configureStudioPay({ paystackKey: config.platformPaystackKey, publicBaseUrl: config.publicBaseUrl, notifyEmail: config.studioNotifyEmail });
  // The studio's own Zaina is on the service's own home page, wherever the service is (staging included).
  setOwnSiteOrigins(STUDIO.businessId, [config.publicBaseUrl]);
  // Every business has a page of its own on the service (/c/<business>, behind its QR code).
  setFrontDoorOrigins([config.publicBaseUrl]);
  setBusinessAddressBase(config.publicBaseUrl);
  // A business that signed up by itself chooses a plan before going live, once the platform offers plans.
  setPlanCheck(planStep);
  setWhatsappRuntime(whatsapp);

  registerExtrasOnce();
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  // Text goes out compressed (pages, the chat widget on every client's website, the dashboard, the API):
  // a guest on a bar's Wi-Fi or a phone's data gets a menu a fraction of the size. Pictures and fonts are already compressed.
  app.use(compression());
  // Behind Cloudflare, the visitor's own address is in the header Cloudflare sets (CLIENT_IP_HEADER=cf-connecting-ip).
  // Without it every visitor would look like one of Cloudflare's addresses and share one visitor's limits.
  // Only trustworthy when every request comes through Cloudflare (DEPLOY.md, section 5).
  const clientIpHeader = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (clientIpHeader) {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const value = String(req.headers[clientIpHeader] ?? "").trim();
      if (isIP(value)) Object.defineProperty(req, "ip", { value, configurable: true, enumerable: true });
      next();
    });
  }
  // Once a browser has reached the service over https, it never uses plain http for it again (HSTS, a year).
  // Behind Railway's proxy, req.secure comes from X-Forwarded-Proto.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
  });
  // Other addresses of this same service (its Railway address, an old domain): pages move to the main address
  // (PUBLIC_BASE_URL) with a permanent redirect, so search engines and people follow. What code and other
  // systems call keeps answering where it is: the chat API and the widget script on clients' sites,
  // webhooks, and anything that isn't a GET. Printed QR codes on the old address still work (they redirect).
  const canonical = config.publicBaseUrl ? new URL(config.publicBaseUrl) : null;
  const redirectHosts = new Set((process.env.REDIRECT_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
  if (canonical) redirectHosts.delete(canonical.hostname);
  if (canonical && redirectHosts.size) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (!redirectHosts.has(req.hostname.toLowerCase()) || (req.method !== "GET" && req.method !== "HEAD")) return next();
      if (/^\/(api|v1)\//.test(req.path) || req.path === "/zaina.js" || req.path === "/widget.js") return next();
      res.redirect(301, `${canonical.origin}${req.originalUrl}`);
    });
  }
  // A business's own address (clubxo.bilamatata.com, src/frontdoor/subdomains.ts): "/" is its page and
  // "/q", "/k" its codes; the chat, its script and the page's styles and pictures answer there as
  // everywhere. Anything else (the dashboard, the studio's site) and the kept names (www., app., …)
  // go to the main address, so a business's address only ever shows that business.
  if (canonical) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      const host = req.hostname;
      const own = businessOfHost(host, config.publicBaseUrl);
      const page = req.method === "GET" || req.method === "HEAD";
      if (!own) {
        if (page && isKeptHost(host, config.publicBaseUrl) && !/^\/(api|v1)\//.test(req.path)) return res.redirect(301, `${canonical.origin}${req.originalUrl}`);
        return next();
      }
      res.locals.businessHost = own;
      if (!page) return next();
      const query = req.url.slice(req.path.length);
      if (req.path === "/") req.url = `/c/${own}${query}`;
      else if (req.path === "/q" || req.path === "/k") req.url = `${req.path}/${own}${query}`;
      // Its own colours, from its own address: the page takes styles only from where it is.
      else if (req.path === `/c/${own}/brand.css`) return next();
      else if (!/^\/(api|v1|c-assets|catalogue|brand|site)\//.test(req.path) && !["/zaina.js", "/widget.js", "/favicon.ico", "/robots.txt"].includes(req.path)) {
        return res.redirect(301, `${canonical.origin}${req.originalUrl}`);
      }
      next();
    });
  }
  // /api/zaina/* is the public name of the API (the widget and embeds use it);
  // it is the same API as /v1/*, which webhooks and the dashboard keep using.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (/^\/api\/zaina(?=\/|\?|$)/.test(req.url)) req.url = `/v1${req.url.slice("/api/zaina".length)}`;
    // Paystack's webhook for the platform's own account, by the name set in Paystack's dashboard.
    else if (/^\/api\/paystack\/webhook(?=\?|$)/.test(req.url)) req.url = `/v1/payments/paystack${req.url.slice("/api/paystack/webhook".length)}`;
    next();
  });
  // Knowledge and price-list routes parse their own, bigger bodies (documents,
  // pasted lists); the WhatsApp and Paystack webhooks need the raw body to
  // check their signatures.
  const json = express.json({ limit: "32kb" });
  app.use((req: Request, res: Response, next: NextFunction) => (
    KNOWLEDGE_PATH.test(req.path) || PRICE_LIST_PATH.test(req.path) || req.path === WEBHOOK_PATH || PAYMENT_WEBHOOK_PATH.test(req.path) ? next() : json(req, res, next)
  ));
  app.use(cors());
  // The Starter tier can't add or change rooms, services, bookings, payments or calendars.
  app.use("/v1/staff/businesses/:businessId", fullTierOnly);
  // A change the team saves (prices, items, rooms, settings) shows on the business's page at once,
  // not after the few seconds its catalogue is kept (src/frontdoor/catalogue.ts).
  app.use("/v1/staff/businesses/:businessId", (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      const id = String(req.params.businessId);
      forgetDoorCatalogue(id);
      res.on("finish", () => forgetDoorCatalogue(id));
    }
    next();
  });

  registerGatewayRoutes(app, config, engine);
  registerStaffAccountRoutes(app, config);
  registerStaffConversationRoutes(app, config);
  registerKnowledgeRoutes(app, config.sessionTokenSecret);
  registerPriceListRoutes(app, config.sessionTokenSecret, engine);
  registerClientHelpRoutes(app, config.sessionTokenSecret, engine);
  registerShopRoutes(app, config.sessionTokenSecret);
  registerPlatformRoutes(app, config);
  registerWhatsappRoutes(app, config, whatsapp);
  registerBookingRoutes(app, config);
  registerSlotRoutes(app, config);
  // The studio's site and invoices (/pay, /pay/BM-…) come before the booking payment pages (/pay/:token).
  registerStudioRoutes(app, config);
  registerPaymentRoutes(app, config);
  registerOrderRoutes(app, config);
  registerCustomerRoutes(app, config);
  registerPerformanceRoutes(app, config);
  registerOwnerRoutes(app, config);
  registerWhatsOnRoutes(app, config);
  registerOutreachRoutes(app, config);
  registerCalendarRoutes(app, config);
  registerSignupRoutes(app, config);
  registerOnboardingRoutes(app, config);
  registerBillingRoutes(app, config);
  registerSupportRoutes(app, config);
  registerNotificationRoutes(app, config);
  registerFrontDoorRoutes(app, config);
  registerCardRoutes(app, config);
  registerInterviewRoutes(app, config);
  registerCapabilityRoutes(app, config);
  registerDescribeRoutes(app, config, engine);
  registerOneTapRoutes(app, config);
  registerMarkFullRoutes(app, config);
  registerIntegrationRoutes(app, config);
  registerWidgetInstallRoutes(app, config);
  registerReviewRoutes(app, config);
  registerOnboardingTrackerRoutes(app, config);
  registerHealthRoutes(app, config);
  registerGoogleSignInRoutes(app, config);
  registerConsoleRoutes(app, config);

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "not_found" });
  });
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[platform] request failed:", error);
    if (res.headersSent) return;
    const type = (error as { type?: string })?.type;
    if (type === "entity.too.large") return res.status(413).json({ error: "too_large" });
    const status = type === "entity.parse.failed" ? 400 : 500;
    res.status(status).json({ error: status === 400 ? "invalid_json" : "server_error" });
  });
  return app;
}

let extrasRegistered = false;
/** Features that add tools or instructions to Zaina, registered once per process. */
function registerExtrasOnce(): void {
  if (extrasRegistered) return;
  extrasRegistered = true;
  registerLeadExtras();
  registerOrderExtras();
  registerCustomerExtras();
  registerOutreachExtras();
  registerSpotExtras();
  registerStayExtras();
  registerStudioExtras();
  registerClientHelpExtras();
  registerPolicyExtras();
  registerIntegrationExtras();
}

function every(label: string, ms: number, job: () => Promise<unknown>): NodeJS.Timeout {
  let running = false;
  jobStarted(label, ms);
  jobFinished(label, null);
  return setInterval(async () => {
    if (running) return;
    running = true;
    jobStarted(label, ms);
    let failure: unknown = null;
    try {
      await job();
    } catch (error) {
      failure = error ?? new Error("failed");
      console.error(`[platform] ${label} failed:`, error);
    } finally {
      running = false;
      // The health check sees a job that stops finishing, or keeps failing (src/ops/health.ts).
      jobFinished(label, failure);
    }
  }, ms);
}

export async function startServer(config: PlatformConfig): Promise<{ server: Server; stop: () => Promise<void> }> {
  initPlatformDb(config.platformDatabaseUrl, {
    appConnectionString: config.platformAppDatabaseUrl,
    ca: config.platformDatabaseCa,
    max: config.databasePoolMax,
  });
  if (!config.platformAppDatabaseUrl && !describeDatabaseUrl(config.platformDatabaseUrl).local) {
    console.warn("[platform] PLATFORM_APP_DATABASE_URL isn't set: business queries sign in as the owner and switch to zaina_app. Set it, so they sign in as zaina_app itself.");
  }
  try {
    await ownerPool().query("select 1");
  } catch (error) {
    throw explainConnectionError(error);
  }
  if (config.migrateOnStart) {
    const applied = await migrate(ownerPool(), { log: (message) => console.log(`[migrate] ${message}`) });
    if (applied.length) console.log(`[migrate] applied ${applied.join(", ")}`);
  } else {
    const pending = await pendingMigrations(ownerPool());
    if (pending.length) {
      throw new Error(`Pending migrations: ${pending.map((migration) => migration.version).join(", ")}. Run npm run migrate first.`);
    }
  }
  // Business data must only ever be read as the restricted role.
  try {
    await assertAppRole();
  } catch (error) {
    throw explainConnectionError(error);
  }
  setSecretKeys(loadSecretKeys());
  await ensureWebPushKeys(config);
  setExtraAllowedOrigins((process.env.EXTRA_ALLOWED_ORIGINS ?? "").split(","));

  const engine: EngineOptions = {
    ai: new GoogleGenAI({ apiKey: config.geminiApiKey }),
    model: config.model,
    saverModel: config.saverModel,
    saverAtShare: config.saverAtPercent / 100,
    turnBudgetMs: config.turnBudgetMs,
    prices: config.modelPriceUsdPerMillion,
    thinking: config.thinking,
  };
  const whatsapp = whatsappContextFor(config, engine);
  const app = createApp(config, engine, whatsapp);
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(config.port, () => resolve(listening));
  });
  console.log(`[platform] listening on ${config.port}`);

  const sweepEveryMs = Number(process.env.HANDOFF_SWEEP_INTERVAL_MS ?? "") || 60_000;
  const jobs = [
    every("unclaimed handoffs", sweepEveryMs, async () => {
      const handedBack = await sweepUnclaimedHandoffs();
      if (handedBack.length) console.log(`[platform] handed back ${handedBack.length} unclaimed chat(s) to Zaina`);
    }),
    every("retention", 60 * 60_000, async () => {
      const deleted = await deleteExpiredConversations();
      if (deleted) console.log(`[platform] deleted ${deleted} expired conversation(s)`);
    }),
    every("rate-limit counters", 60 * 60_000, () => pruneRateLimitCounters()),
    every("sign-in codes", 6 * 60 * 60_000, () => pruneSignInRecords()),
    // Unpaid bookings let go of their rooms; payments a provider settled without telling us are asked about.
    every("bookings and payments", Number(process.env.BOOKING_SWEEP_INTERVAL_MS ?? "") || 60_000, async () => {
      const expired = await expireHolds();
      if (expired.length) console.log(`[platform] ${expired.length} unpaid booking(s) let go of their rooms`);
      // Unpaid orders, and requests the team never answered, put their stock back; the customer hears.
      const lapsed = await expireOrders();
      for (const { business, order } of lapsed) void tellOrderCustomer(business, order, "expired");
      if (lapsed.length) console.log(`[platform] ${lapsed.length} unpaid order(s) put their stock back`);
      await sweepPendingPayments();
    }),
    ...(whatsapp ? [every("whatsapp", Number(process.env.WHATSAPP_SWEEP_INTERVAL_MS ?? "") || 5_000, () => sweepWhatsapp(whatsapp))] : []),
    // The free reminder to reply ON, before a team member's free 24 hours of WhatsApp alerts run out.
    ...(whatsapp ? [every("whatsapp alert reminders", Number(process.env.ALERT_REMINDER_INTERVAL_MS ?? "") || 5 * 60_000, () => sweepAlertWindows())] : []),
    // A shop book day left open past its reminder time: the owner hears, the attendant is nudged.
    every("shop online orders", Number(process.env.SHOP_ONLINE_INTERVAL_MS ?? "") || 60_000, () => syncAllOnline()),
    every("shop reminders", Number(process.env.SHOP_REMINDER_INTERVAL_MS ?? "") || 10 * 60_000, async () => {
      const reminded = await remindOpenDays(whatsapp ?? null);
      if (reminded) console.log(`[platform] reminded ${reminded} shop(s) to close the day`);
    }),
    // Busy times from connected calendars and iCal links in; confirmed bookings out to Google Calendar.
    every("calendars", Number(process.env.CALENDAR_SYNC_INTERVAL_MS ?? "") || 10 * 60_000, () => syncAllCalendars()),
    // Callbacks customers asked for: the team is reminded when one is due.
    // Chats, requests, bookings and orders filed under their customer (src/customers).
    every("customers", Number(process.env.CUSTOMER_SWEEP_INTERVAL_MS ?? "") || 60_000, async () => {
      const linked = await linkCustomers();
      if (linked) console.log(`[platform] filed ${linked} record(s) under their customer`);
    }),
    // Early on the 1st, last month's Business Performance Report to each business's owners and managers.
    every("performance reports", Number(process.env.PERFORMANCE_REPORT_INTERVAL_MS ?? "") || 30 * 60_000, async () => {
      const sent = await sendMonthlyReports();
      if (sent) console.log(`[platform] sent ${sent} monthly performance report(s)`);
    }),
    // Reminders, follow-ups, feedback requests and approved offers, within consent and each channel's rules.
    every("outreach", Number(process.env.OUTREACH_INTERVAL_MS ?? "") || 5 * 60_000, async () => {
      const sent = await runOutreach();
      if (sent) console.log(`[platform] sent ${sent} outreach message(s)`);
    }),
    every("callbacks", Number(process.env.CALLBACK_SWEEP_INTERVAL_MS ?? "") || 60_000, () => sweepCallbacks()),
    // Websites a business asked to keep in step with: read again every week.
    every("websites", Number(process.env.WEBSITE_SYNC_INTERVAL_MS ?? "") || 60 * 60_000, () => syncWebsites()),
    every("catalogue feeds", Number(process.env.FEED_SYNC_INTERVAL_MS ?? "") || 60 * 60_000, () => syncFeeds()),
    // Plans move on: invoices out a week ahead, overdue ones marked, unpaid businesses paused, ended plans closed.
    every("billing", Number(process.env.BILLING_SWEEP_INTERVAL_MS ?? "") || 5 * 60_000, async () => {
      const moved = await sweepBilling();
      if (moved) console.log(`[platform] billing moved on for ${moved} business(es)`);
      await sweepInvoicePayments();
    }),
    // The studio's own invoices: payments Paystack settled without the payer coming back.
    every("studio invoices", Number(process.env.BOOKING_SWEEP_INTERVAL_MS ?? "") || 60_000, () => sweepStudio()),
  ];
  // Is everything working? Checked every minute; the studio is emailed when something stays wrong, and when it's fixed.
  const health = setInterval(() => void monitorHealth(config.studioNotifyEmail).catch((error) => console.error("[health] check failed:", error)), Number(process.env.HEALTH_CHECK_INTERVAL_MS ?? "") || 60_000);
  jobs.push(health);

  const stop = async () => {
    jobs.forEach(clearInterval);
    setWhatsappRuntime(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePlatformDb();
  };
  return { server, stop };
}
