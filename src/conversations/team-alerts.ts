// src/conversations/team-alerts.ts
//
// Telling a business's people what needs them.
//
//   - The business's connector hears every event, as before (TBM: its ops
//     emails and its admins' phone pushes).
//   - The platform alerts the business's own staff, on their phones and
//     browsers (web push) and by email:
//       a waiting chat          the person it was routed to, or everyone
//       still waiting           everyone (nobody claimed it in time)
//       a callback to make      everyone
//       trouble                 managers and owners (system errors, a
//                               used-up daily model budget)
//       the customer replied    the person handling the chat (push only)
//       a booking request       people who answer chats
//       an M-Pesa code to check people who answer chats
//       a new confirmed booking people who answer chats
//       a paid booking without  managers and owners
//       its rooms
//       a new lead              people who answer chats (someone wants
//                               the team to get back to them)
//
// Alerts are best-effort: a failure is logged, never shown to the customer,
// and never holds up a reply.

import webpush from "web-push";
import type { AlertEmailConfig, PlatformConfig, WebPushConfig } from "../config.ts";
import { connectorFor } from "../connectors/registry.ts";
import type { TeamEvent } from "../connectors/types.ts";
import { deletePushSubscription, markPushSubscriptionUsed } from "../db/platform-scope.ts";
import type { Business } from "../db/schema.ts";
import { inBusiness } from "../db/tenant.ts";
import { getBusinessSettings } from "../businesses/settings.ts";
import { oneTapLinks } from "../booking/one-tap.ts";
import { sendIntegrationEvent } from "../integrations/events.ts";
import { notifyRecipients, type RecipientAlert } from "../notifications/dispatch.ts";
import { sendTemplate, sendText, type GraphFailure } from "../channels/whatsapp/graph.ts";
import { everyBusiness } from "../businesses/registry.ts";
import { teamLineFor } from "../channels/whatsapp/numbers.ts";

export type AlertEvent =
  | TeamEvent
  /** Nobody claimed a waiting chat that was offered to one person: tell everyone. */
  | { kind: "handoff-unclaimed"; sessionId: string; reason: string; routedTo: string | null }
  /** The customer wrote in a chat a person is handling. */
  | { kind: "customer-replied"; sessionId: string; preview: string }
  /** Something about a booking needs the team, or is worth knowing. */
  | { kind: "booking"; what: "request" | "confirmed" | "conflict" | "code"; bookingId: string; sessionId: string | null; summary: string }
  /** Someone left their details for the team to get back to them. */
  | { kind: "lead"; leadId: number; sessionId: string | null; summary: string; title?: string; urgent?: boolean }
  /** Something about an order from the catalogue needs the team, or is worth knowing. */
  | { kind: "order"; what: "request" | "new" | "paid" | "code" | "conflict"; orderId: string; sessionId: string | null; summary: string }
  /** The team closed a chat: the addresses that asked for transcripts get it. */
  | { kind: "chat-closed"; sessionId: string }
  /** The shop book (src/shop): the day was closed (its takings and anything short), or a sale was cancelled. */
  | { kind: "shop"; what: "closed" | "voided" | "not_closed" | "overnight"; day: string; summary: string; urgent: boolean };

type Settings = { webPush: WebPushConfig | null; alertEmail: AlertEmailConfig | null; publicBaseUrl: string | null; graphVersion: string | null };
let settings: Settings = { webPush: null, alertEmail: null, publicBaseUrl: null, graphVersion: null };

export function configureTeamAlerts(config: Pick<PlatformConfig, "webPush" | "alertEmail" | "publicBaseUrl" | "whatsapp">) {
  settings = { webPush: config.webPush, alertEmail: config.alertEmail, publicBaseUrl: config.publicBaseUrl, graphVersion: config.whatsapp?.graphVersion ?? null };
}

export function pushPublicKey(): string | null {
  return settings.webPush?.publicKey ?? null;
}

type Person = { id: string; name: string; email: string; role: string; alertEmail: boolean };
type Alert = { title: string; body: string; sessionId: string | null; urgent: boolean; bookingId?: string; leadId?: number; orderId?: string; oneTap?: boolean; page?: string };

const ORDER_ALERTS: Record<"request" | "new" | "paid" | "code" | "conflict", { title: string; urgent: boolean }> = {
  request: { title: "An order to accept", urgent: true },
  new: { title: "A new order to prepare", urgent: true },
  paid: { title: "An order was paid: prepare it", urgent: true },
  code: { title: "An M-Pesa code to check for an order", urgent: true },
  conflict: { title: "An order needs you", urgent: true },
};

/** Everyone who works for the business, with their role. */
async function peopleOf(businessId: string): Promise<Person[]> {
  return inBusiness(async (_db, client) => {
    const { rows } = await client.query<{ id: string; name: string; email: string; role: string; alert_email: boolean }>(
      `select u.id, u.name, u.email, m.role, m.alert_email
       from staff_memberships as m join staff_users as u on u.id = m.user_id
       where m.business_id = $1 and u.disabled_at is null`,
      [businessId],
    );
    return rows.map((row) => ({ id: row.id, name: row.name, email: row.email, role: row.role, alertEmail: row.alert_email }));
  }, businessId);
}

const answersChats = (person: Person) => person.role !== "viewer";
const runsTheBusiness = (person: Person) => person.role === "manager" || person.role === "owner";

async function sessionHandler(businessId: string, sessionId: string): Promise<string | null> {
  return inBusiness(async (_db, client) => {
    const { rows: [row] } = await client.query<{ handler: string | null }>(
      "select coalesce(claimed_by, routed_to) as handler from chat_sessions where business_id = $1 and id = $2",
      [businessId, sessionId],
    );
    return row?.handler ?? null;
  }, businessId);
}

/** What the added addresses are told for an event; null: nothing (system trouble and budgets are for the team). */
function recipientAlert(event: AlertEvent, alert: Alert | null): RecipientAlert | null {
  if (event.kind === "chat-closed") return { title: "Conversation closed", body: "The team closed this conversation. Here is how it went.", sessionId: event.sessionId, takeover: false };
  if (!alert) return null;
  if (event.kind === "handoff" || event.kind === "handoff-unclaimed") return { title: alert.title, body: alert.body, sessionId: alert.sessionId, takeover: true };
  if (event.kind === "callback" || event.kind === "lead" || (event.kind === "booking" && event.what !== "conflict") || (event.kind === "order" && event.what !== "conflict")) {
    return { title: alert.title, body: alert.body, sessionId: alert.sessionId, bookingId: alert.bookingId, leadId: alert.leadId, orderId: alert.orderId, takeover: false };
  }
  return null;
}

function consoleLink(businessId: string, alert: Pick<Alert, "sessionId" | "bookingId" | "leadId" | "orderId" | "page">): string {
  const base = settings.publicBaseUrl ?? "";
  const page = alert.page ? alert.page : alert.bookingId ? `bookings/${alert.bookingId}` : alert.orderId ? `orders/${alert.orderId}` : alert.leadId ? "leads" : `inbox${alert.sessionId ? `/${alert.sessionId}` : ""}`;
  return `${base}/app/#/b/${encodeURIComponent(businessId)}/${page}`;
}

const BOOKING_ALERTS = {
  request: { title: "A booking request to answer", urgent: true },
  code: { title: "An M-Pesa payment to check", urgent: true },
  confirmed: { title: "New booking confirmed", urgent: false },
  conflict: { title: "A paid booking needs its rooms", urgent: true },
} as const;

/** Who hears about an event, and what they're told. Null: the platform sends nothing for it. */
async function plan(business: Business, event: AlertEvent): Promise<{ people: Person[]; alert: Alert; email: boolean } | null> {
  const people = await peopleOf(business.id);
  const byId = (id: string | null | undefined) => people.filter((person) => person.id === id);
  switch (event.kind) {
    case "handoff": {
      const routed = event.routedTo ? byId(event.routedTo.userId) : [];
      return {
        people: routed.length ? routed : people.filter(answersChats),
        alert: { title: "A customer is waiting for you", body: event.reason, sessionId: event.sessionId, urgent: true },
        email: true,
      };
    }
    case "handoff-unclaimed":
      return {
        people: people.filter((person) => answersChats(person) && person.id !== event.routedTo),
        alert: { title: "A customer is still waiting", body: `Nobody has claimed this chat yet: ${event.reason}`, sessionId: event.sessionId, urgent: true },
        email: true,
      };
    case "callback":
      return {
        people: people.filter(answersChats),
        alert: {
          title: "Call a customer back",
          body: `${event.why === "offline" ? "They wrote while the team was offline" : "Nobody claimed the chat in time"}: ${event.reason}`,
          sessionId: event.sessionId,
          urgent: false,
        },
        email: true,
      };
    case "customer-replied": {
      const handler = await sessionHandler(business.id, event.sessionId);
      return handler
        ? { people: byId(handler), alert: { title: "The customer replied", body: event.preview, sessionId: event.sessionId, urgent: true }, email: false }
        : null;
    }
    case "system-error":
      return {
        people: people.filter(runsTheBusiness),
        alert: { title: "Zaina needs a look", body: event.summary, sessionId: event.sessionId && event.sessionId !== "-" ? event.sessionId : null, urgent: false },
        email: true,
      };
    case "booking":
      return {
        people: people.filter(event.what === "conflict" ? runsTheBusiness : answersChats),
        // A request can be accepted or declined straight from the email.
        alert: { ...BOOKING_ALERTS[event.what], body: event.summary, sessionId: event.sessionId, bookingId: event.bookingId, oneTap: event.what === "request" },
        email: true,
      };
    case "order":
      return {
        people: people.filter(event.what === "conflict" ? runsTheBusiness : answersChats),
        alert: { ...ORDER_ALERTS[event.what], body: event.summary, sessionId: event.sessionId, orderId: event.orderId },
        email: true,
      };
    case "lead":
      return {
        people: people.filter(answersChats),
        alert: { title: event.title ?? "A customer wants you to get back to them", body: event.summary, sessionId: event.sessionId, leadId: event.leadId, urgent: event.urgent ?? false },
        email: true,
      };
    case "spend-cap":
      return {
        people: people.filter(runsTheBusiness),
        alert: {
          title: "Zaina reached today's model budget",
          body: `${event.usedTokens.toLocaleString("en-US")} of ${event.capTokens.toLocaleString("en-US")} tokens used on ${event.day}. Customers get your contact details until tomorrow.`,
          sessionId: null,
          urgent: false,
        },
        email: true,
      };
    case "shop":
      // The money side of the counter: for the people who run the business.
      return {
        people: people.filter(runsTheBusiness),
        alert: { title: event.what === "closed" ? `Shop book closed for ${event.day}` : event.what === "not_closed" ? `Shop book not closed yet: ${event.day}` : event.what === "overnight" ? `Stock gone overnight: ${event.day}` : "A sale was cancelled", body: event.summary, sessionId: null, urgent: event.urgent, page: `shop/${event.what === "closed" ? "report" : "today"}` },
        email: true,
      };
    default:
      return null;
  }
}

type PushRequest = { method: string; headers: Record<string, string | number>; body: Buffer | null; endpoint: string };
const buildPushRequest = (webpush as unknown as {
  generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { TTL: number; urgency: string; vapidDetails: { subject: string; publicKey: string; privateKey: string } },
  ): PushRequest;
}).generateRequestDetails;

async function sendPushes(businessId: string, people: Person[], alert: Alert, businessName: string): Promise<number> {
  const config = settings.webPush;
  if (!config || people.length === 0) return 0;
  const subscriptions = await inBusiness(async (_db, client) => (await client.query<{ endpoint: string; p256dh: string; auth: string }>(
    "select endpoint, p256dh, auth from staff_push_subscriptions where user_id = any($1::uuid[])",
    [people.map((person) => person.id)],
  )).rows, businessId);
  const payload = JSON.stringify({
    title: `${alert.title} · ${businessName}`,
    body: alert.body.slice(0, 180),
    url: consoleLink(businessId, alert),
    tag: alert.bookingId ? `booking-${alert.bookingId}` : alert.orderId ? `order-${alert.orderId}` : alert.leadId ? `lead-${alert.leadId}` : alert.sessionId ?? `business-${businessId}`,
  });
  let sent = 0;
  await Promise.all(subscriptions.map(async (subscription) => {
    try {
      const request = buildPushRequest(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        payload,
        { TTL: alert.urgent ? 3600 : 6 * 3600, urgency: alert.urgent ? "high" : "normal", vapidDetails: config },
      );
      const response = await fetch(request.endpoint, {
        method: request.method,
        headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)])),
        body: request.body ?? undefined,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 404 || response.status === 410) {
        // The browser dropped the subscription: stop sending to it.
        await deletePushSubscription(subscription.endpoint);
      } else if (response.ok) {
        sent += 1;
        await markPushSubscriptionUsed(subscription.endpoint);
      } else {
        console.warn(`[alerts] push refused (${response.status}) for a device of ${businessId}`);
      }
    } catch (error) {
      console.error(`[alerts] push failed for a device of ${businessId}:`, (error as Error).message);
    }
  }));
  return sent;
}

/** For a booking request: accept or decline in one tap, from the email (links signed for this person, valid for 3 days). */
function oneTapLines(businessId: string, alert: Alert, person: Person): string[] {
  if (!alert.oneTap || !alert.bookingId) return [];
  const links = oneTapLinks(businessId, alert.bookingId, person.id);
  return links ? [`Accept it: ${links.accept}`, `Decline it: ${links.decline}`, ""] : [];
}

async function sendEmails(businessId: string, people: Person[], alert: Alert, businessName: string): Promise<number> {
  const config = settings.alertEmail;
  const recipients = people.filter((person) => person.alertEmail);
  if (!config || recipients.length === 0) return 0;
  let sent = 0;
  for (const person of recipients) {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${config.resendApiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: config.from,
          to: [person.email],
          subject: `[${businessName}] ${alert.title}`,
          text: [
            `Hi ${person.name.split(/\s+/)[0]},`,
            "",
            alert.body,
            "",
            ...oneTapLines(businessId, alert, person),
            settings.publicBaseUrl
              ? `${alert.page ? "Open the shop book" : alert.bookingId ? "Open the booking" : alert.orderId ? "Open the order" : alert.leadId ? "Open your leads" : "Open the chat"}: ${consoleLink(businessId, alert)}`
              : `Open the Zaina console to see the ${alert.page ? "shop book" : alert.bookingId ? "booking" : alert.orderId ? "order" : alert.leadId ? "lead" : "chat"}.`,
            "",
            "You get these emails because you work on this business's chats. You can turn them off in the console (menu → Alerts).",
          ].join("\n"),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) sent += 1;
      else console.warn(`[alerts] email refused (${response.status}) for ${businessId}`);
    } catch (error) {
      console.error(`[alerts] email failed for ${businessId}:`, (error as Error).message);
    }
  }
  return sent;
}

/** Alerts the business's people (and its connector) about an event. Never throws. */
export async function alertTeam(business: Business, event: AlertEvent): Promise<void> {
  // The business's own system hears about it too, if it asked (Phase 4 events).
  void sendIntegrationEvent(business, event);
  const connectorEvent = event.kind !== "handoff-unclaimed" && event.kind !== "customer-replied" && event.kind !== "booking" && event.kind !== "order" && event.kind !== "lead" && event.kind !== "chat-closed" && event.kind !== "shop";
  await Promise.all([
    connectorEvent
      ? connectorFor(business)
        .then((connector) => connector.notifyTeam(business, event as TeamEvent))
        .catch((error) => console.error(`[alerts] ${business.id} connector alert (${event.kind}) failed:`, error))
      : Promise.resolve(),
    (async () => {
      try {
        const target = await plan(business, event);
        const businessSettings = await getBusinessSettings(business.id);
        const name = businessSettings?.displayName ?? business.name;
        // The addresses the business added (Settings → Notifications), each with what it chose.
        const forRecipients = recipientAlert(event, target?.alert ?? null);
        if (forRecipients) {
          await notifyRecipients(business, name, businessSettings?.assistantName ?? "Zaina", forRecipients, forRecipients.sessionId || forRecipients.bookingId || forRecipients.orderId || forRecipients.leadId ? consoleLink(business.id, forRecipients) : null);
        }
        if (!target || target.people.length === 0) return;
        await Promise.all([
          sendPushes(business.id, target.people, target.alert, name),
          target.email ? sendEmails(business.id, target.people, target.alert, name) : Promise.resolve(0),
          // On WhatsApp: what needs someone now, and callbacks; not each reply in a chat they're already in.
          (target.alert.urgent || event.kind === "callback") && event.kind !== "customer-replied"
            ? sendWhatsapps(business.id, target.people, target.alert, name).catch((error) => {
              console.error(`[alerts] ${business.id} WhatsApp alert (${event.kind}) failed:`, error);
              return 0;
            })
            : Promise.resolve(0),
        ]);
      } catch (error) {
        console.error(`[alerts] ${business.id} staff alert (${event.kind}) failed:`, error);
      }
    })(),
  ]);
}

// ── On WhatsApp ──
// Urgent alerts (a customer waiting, orders, bookings, payments to check)
// and callbacks also go to the WhatsApp of each person who linked their
// number and turned this on, from the business's own WhatsApp number.
//
// Free: for 24 hours after the person last wrote to that number, WhatsApp
// lets the business write to them at no charge, so the alert goes as a plain
// message. An hour before those 24 hours run out they get a free reminder to
// reply ON, which opens another 24 hours (sweepAlertWindows).
// Paid, only if they chose it: once the 24 hours have run out, WhatsApp only
// lets an approved template through, and Meta charges for it: the
// business's "team_alert", with three blanks (the business, what happened,
// the link). Otherwise their WhatsApp alerts pause until they write again;
// phone and email alerts carry on. Each person sees how it's going in their
// alert settings, and can send themselves a test.

export const TEAM_ALERT_TEMPLATE = { name: "team_alert", language: "en" } as const;
/** WhatsApp's free window is 24 hours; a few minutes are kept back for the message to arrive. */
const FREE_WINDOW = "23 hours 55 minutes";

/** The template's three blanks: one line each, as WhatsApp requires. */
export function whatsappAlertParameters(businessName: string, alert: Pick<Alert, "title" | "body">, link: string): string[] {
  const line = (text: string, max: number) => text.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, max) || "-";
  const what = alert.body && alert.body.trim() ? `${alert.title.replace(/[.:]$/, "")}: ${alert.body}` : alert.title;
  return [line(businessName, 60), line(what, 700), line(link, 300)];
}

/** The same alert as a plain WhatsApp message, for the free 24 hours. */
export function whatsappAlertText(businessName: string, alert: Pick<Alert, "title" | "body">, link: string): string {
  return [`*${alert.title.replace(/[.:]$/, "")}* · ${businessName}`, alert.body?.trim() || null, `Open it: ${link}`].filter(Boolean).join("\n").slice(0, 1500);
}

function whyNotSent(failure: GraphFailure): string {
  if (failure.code === 132001) return `WhatsApp hasn't approved the template "${TEAM_ALERT_TEMPLATE.name}" (English) for this number yet.`;
  if (failure.code === 132000) return `The template "${TEAM_ALERT_TEMPLATE.name}" needs exactly 3 blanks ({{1}}, {{2}}, {{3}}).`;
  if (failure.authProblem) return "The business's WhatsApp connection needs reconnecting (Settings → WhatsApp).";
  return `WhatsApp didn't send it: ${failure.title || "no answer"}${failure.code ? ` (${failure.code})` : ""}.`.slice(0, 300);
}

type Linked = { user_id: string; address: string; paid_alerts: boolean; free: boolean };
type Content = { text: string; parameters: string[] };

/** Sends one alert to one person: free within their 24 hours, else as the paid template if they chose it. Null when sent, else why not. */
async function sendWhatsappAlert(businessId: string, person: Linked, content: Content): Promise<string | null> {
  if (!person.free && !person.paid_alerts) return "paused";
  // Its own number, or Bila Matata's line until it has one (numbers.ts).
  const connection = settings.graphVersion ? (await teamLineFor(businessId))?.connection ?? null : null;
  if (!settings.graphVersion || !connection) return "The business's WhatsApp number isn't connected.";
  const target = { version: settings.graphVersion, phoneNumberId: connection.phoneNumberId, accessToken: connection.accessToken };
  const result = person.free
    ? await sendText(target, person.address, content.text)
    : await sendTemplate(target, person.address, { name: TEAM_ALERT_TEMPLATE.name, language: TEAM_ALERT_TEMPLATE.language, bodyParameter: null, bodyParameters: content.parameters });
  const problem = result.ok ? null : whyNotSent(result);
  await inBusiness((_db, client) => client.query(
    problem === null
      ? "update staff_whatsapp set alert_sent_at = now(), alert_error = null, alert_error_at = null where business_id = $1 and user_id = $2"
      : "update staff_whatsapp set alert_error = $3, alert_error_at = now() where business_id = $1 and user_id = $2",
    problem === null ? [businessId, person.user_id] : [businessId, person.user_id, problem],
  ), businessId);
  if (problem) console.error(`[alerts] ${businessId} WhatsApp alert not sent: ${problem}`);
  return problem;
}

async function linkedPeople(businessId: string, userIds: string[], onlyAlertsOn: boolean): Promise<Linked[]> {
  return inBusiness(async (_db, client) => (await client.query<Linked>(
    `select user_id, address, paid_alerts, coalesce(last_message_at > now() - interval '${FREE_WINDOW}', false) as free
     from staff_whatsapp where business_id = $1 and user_id = any($2::uuid[]) and address is not null ${onlyAlertsOn ? "and whatsapp_alerts" : ""}`,
    [businessId, userIds],
  )).rows, businessId);
}

async function sendWhatsapps(businessId: string, people: Person[], alert: Alert, businessName: string): Promise<number> {
  if (!settings.graphVersion || people.length === 0) return 0;
  const linked = await linkedPeople(businessId, people.map((person) => person.id), true);
  if (linked.length === 0) return 0;
  const link = consoleLink(businessId, alert);
  const content = { text: whatsappAlertText(businessName, alert, link), parameters: whatsappAlertParameters(businessName, alert, link) };
  let sent = 0;
  for (const person of linked) if ((await sendWhatsappAlert(businessId, person, content)) === null) sent++;
  return sent;
}

/** A person's WhatsApp alerts: on or off, free until when, paid when paused, and how the last one went. */
export async function whatsappAlertState(businessId: string, userId: string): Promise<{ on: boolean; paid: boolean; freeUntil: Date | null; sentAt: Date | null; error: string | null; errorAt: Date | null }> {
  const row = await inBusiness(async (_db, client) => (await client.query<{ whatsapp_alerts: boolean; paid_alerts: boolean; free_until: Date | null; alert_sent_at: Date | null; alert_error: string | null; alert_error_at: Date | null }>(
    `select whatsapp_alerts, paid_alerts, alert_sent_at, alert_error, alert_error_at,
            case when last_message_at > now() - interval '${FREE_WINDOW}' then last_message_at + interval '${FREE_WINDOW}' end as free_until
     from staff_whatsapp where business_id = $1 and user_id = $2 and address is not null`,
    [businessId, userId],
  )).rows[0], businessId);
  return { on: row?.whatsapp_alerts ?? false, paid: row?.paid_alerts ?? false, freeUntil: row?.free_until ?? null, sentAt: row?.alert_sent_at ?? null, error: row?.alert_error ?? null, errorAt: row?.alert_error_at ?? null };
}

/** Turns a person's WhatsApp alerts on or off, and whether they're also sent (paid) once the free 24 hours run out. False when their number isn't linked. */
export async function setWhatsappAlerts(businessId: string, userId: string, change: { on?: boolean; paid?: boolean }): Promise<boolean> {
  const { rowCount } = await inBusiness((_db, client) => client.query(
    `update staff_whatsapp set whatsapp_alerts = coalesce($3, whatsapp_alerts), paid_alerts = coalesce($4, paid_alerts)
     where business_id = $1 and user_id = $2 and address is not null`, [businessId, userId, change.on ?? null, change.paid ?? null]), businessId);
  return Boolean(rowCount);
}

/** They wrote to the business's number: the next 24 hours of alerts are free. */
export async function openAlertWindow(businessId: string, address: string): Promise<void> {
  await inBusiness((_db, client) => client.query("update staff_whatsapp set last_message_at = now() where business_id = $1 and address = $2", [businessId, address]), businessId);
}

/** A test alert to the person's own linked number. Null when sent, else why not. */
export async function sendTestWhatsappAlert(business: Business, userId: string): Promise<string | null> {
  const [person] = await linkedPeople(business.id, [userId], false);
  if (!person) return "Link your WhatsApp number first.";
  const name = (await getBusinessSettings(business.id))?.displayName ?? business.name;
  const alert = { title: "A test alert", body: "real alerts look like this: a customer waiting, a new order, a booking request or a callback to make" };
  const link = consoleLink(business.id, { sessionId: null });
  const problem = await sendWhatsappAlert(business.id, person, { text: whatsappAlertText(name, alert, link), parameters: whatsappAlertParameters(name, alert, link) });
  if (problem === "paused") return "Your free 24 hours aren't open: send ON from your WhatsApp to the business's WhatsApp number, then try again.";
  return problem;
}

/**
 * An hour before a person's free 24 hours run out, a free reminder to reply
 * ON (once each time). Every few minutes, for every business.
 */
export async function sweepAlertWindows(): Promise<number> {
  if (!settings.graphVersion) return 0;
  let reminded = 0;
  for (const business of await everyBusiness()) {
    if (business.status === "paused") continue;
    try {
      const due = await inBusiness(async (_db, client) => (await client.query<{ address: string }>(
        `update staff_whatsapp set renew_reminded_at = now()
         where business_id = $1 and address is not null and whatsapp_alerts
           and last_message_at <= now() - interval '22 hours 55 minutes' and last_message_at > now() - interval '23 hours 40 minutes'
           and (renew_reminded_at is null or renew_reminded_at < last_message_at)
         returning address`, [business.id])).rows, business.id);
      if (due.length === 0) continue;
      const connection = (await teamLineFor(business.id))?.connection;
      if (!connection) continue;
      const name = (await getBusinessSettings(business.id))?.displayName ?? business.name;
      const target = { version: settings.graphVersion, phoneNumberId: connection.phoneNumberId, accessToken: connection.accessToken };
      for (const { address } of due) {
        const sent = await sendText(target, address, `Your WhatsApp alerts for ${name} pause in about an hour. Reply *ON* to keep them coming, free, for another 24 hours.`);
        if (sent.ok) reminded++;
      }
    } catch (error) {
      console.error(`[alerts] ${business.id} WhatsApp alert reminders failed:`, error);
    }
  }
  return reminded;
}
