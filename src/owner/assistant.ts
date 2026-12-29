// src/owner/assistant.ts
//
// The team running the business from WhatsApp. A team member whose number is
// linked (staff_whatsapp) writes to the business's own WhatsApp number; their
// messages come here instead of becoming a customer's chat.
//
//   LINK 123456     the code from the dashboard (Settings → Manage from
//                   WhatsApp), sent from their own phone: links that number
//   YES / NO        apply or cancel the change waiting for them. This is
//                   decided here, by the server, never by the model: Zaina
//                   can prepare a change, she can't apply one
//   anything else   Zaina, as the team's assistant: questions about the
//                   business answered from the records (orders today,
//                   prices, delivery areas), and changes prepared with what
//                   they'll affect (changes.ts)
//
// Changing anything needs a manager or owner, checked when it's prepared and
// again when it's applied. Every change is logged with who said YES or NO.

import { randomInt } from "node:crypto";
import { Type, type FunctionDeclaration } from "@google/genai";
import { formatMoney } from "../booking/money.ts";
import { getBusinessSettings } from "../businesses/settings.ts";
import { businessCapabilities } from "../capabilities/of-business.ts";
import type { WhatsappContext } from "../channels/whatsapp/context.ts";
import { splitMessage, toWhatsappText } from "../channels/whatsapp/format.ts";
import { sendButtons, sendList, sendText } from "../channels/whatsapp/graph.ts";
import { amendSale, answerGuide, applyShopChange, guideAgain, isGuide, runShopTool, shopExample, unpaidNote, SHOP_INSTRUCTIONS, shopDeclarations, shopFor, shopReply, type GuideStep, type Lang, type ShopReply } from "../shop/whatsapp.ts";
import { getBook } from "../shop/store.ts";
import type { Catalog as ShopCatalog } from "../shop/store.ts";
import { connectionFor, teamLineFor } from "../channels/whatsapp/numbers.ts";
import { anyBusinessById } from "../businesses/registry.ts";
import { lineCodeOwner, lineTeamsOf, type LineTeam } from "../db/platform-scope.ts";
import { STUDIO } from "../studio/brand.ts";
import type { InboundMessage } from "../channels/whatsapp/webhook.ts";
import type { Business } from "../db/schema.ts";
import { openAlertWindow, setWhatsappAlerts } from "../conversations/team-alerts.ts";
import { inBusiness, runForBusiness } from "../db/tenant.ts";
import { consumeLimits } from "../gateway/rate-limit.ts";
import { getOrderSettings } from "../orders/settings.ts";
import { listPriceItems, priceText } from "../prices/price-list.ts";
import { matchPriceItems } from "../prices/tool.ts";
import { ROLE_RANK } from "../staff/auth.ts";
import {
  applyChange, CHANGE_MINUTES, claimChange, decide, settleChange, pendingChange, prepareClosedDays, prepareDeliveryArea, prepareNewItem, preparePrice, prepareRemoveWhatsOn, prepareStock, prepareWhatsOn, savePending, type Prepared,
} from "./changes.ts";
import { refusedThinking, thinkingConfigFor } from "../engine/agent.ts";
import { listWhatsOn, localDay, whenOf } from "../whats-on/whats-on.ts";

type Staff = { userId: string; name: string; role: string; lang?: Lang | null };
const tr = (staff: Staff | null, en: string, sw: string) => (staff?.lang === "sw" ? sw : en);

const ALERTS_ON = /^\s*(on|alerts on|👍)\s*[.!]?\s*$/i;
// "ok", "thanks" after an alert: it already renewed their free 24 hours; no answer needed.
const THANKS = /^\s*(ok|okay|k|sawa|noted|thanks|thank you|thx|asante|asante sana|got it|seen)\s*[.!]?\s*$/i;
const ALERTS_OFF = /^\s*(off|alerts off|stop alerts)\s*[.!]?\s*$/i;
const YES = /^(yes|y|yes please|ndio|ndiyo|confirm|apply|sawa)[.! ]*$/i;
const NO = /^(no|n|hapana|cancel|stop|don'?t)[.! ]*$/i;
const LINK = /^\s*link\s+(\d{6})\s*$/i;
/** On Bila Matata's number, for someone on more than one team there: which business answers. */
const SWITCH = /^\s*(switch|switch business|change business|badilisha|badili biashara)\s*[.!]?\s*$/i;

// ── Linking a number ──────────────────────────────────────────────────

/**
 * A fresh code for this team member to send from their phone: 15 minutes
 * when they ask for it themselves, a day when a manager hands it to an
 * attendant (a QR to scan). Guessing is capped at 5 tries an hour a number
 * (linkFrom), so a day's code is as safe as a quarter hour's.
 */
export async function newLinkCode(businessId: string, userId: string, minutes = 15): Promise<{ code: string; expiresAt: Date }> {
  const expiresAt = new Date(Date.now() + minutes * 60_000);
  for (let attempt = 0; ; attempt++) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    try {
      await inBusiness((_db, client) => client.query(
        `insert into staff_whatsapp (business_id, user_id, link_code, link_expires_at) values ($1, $2, $3, $4)
         on conflict (business_id, user_id) do update set link_code = $3, link_expires_at = $4`, [businessId, userId, code, expiresAt]), businessId);
      return { code, expiresAt };
    } catch (error) {
      // Another live code in the business is the same (one in a million): another is drawn.
      if ((error as { code?: string }).code !== "23505" || attempt >= 4) throw error;
    }
  }
}

export async function linkedNumber(businessId: string, userId: string): Promise<{ address: string | null; code: string | null; expiresAt: Date | null }> {
  return inBusiness(async (_db, client) => {
    const { rows: [row] } = await client.query("select address, link_code, link_expires_at from staff_whatsapp where business_id = $1 and user_id = $2", [businessId, userId]);
    const live = row?.link_code && row.link_expires_at > new Date();
    return { address: row?.address ?? null, code: live ? row.link_code : null, expiresAt: live ? row.link_expires_at : null };
  }, businessId);
}

export async function unlinkNumber(businessId: string, userId: string): Promise<void> {
  await inBusiness((_db, client) => client.query("delete from staff_whatsapp where business_id = $1 and user_id = $2", [businessId, userId]), businessId);
}

/** The team member this number belongs to, while they still work for the business. */
async function staffForNumber(businessId: string, address: string): Promise<Staff | null> {
  return inBusiness(async (_db, client) => {
    const { rows: [row] } = await client.query<{ user_id: string; name: string; role: string; language: Lang | null }>(
      `select w.user_id, u.name, m.role, w.language from staff_whatsapp w
       join staff_memberships m on m.business_id = w.business_id and m.user_id = w.user_id
       join staff_users u on u.id = w.user_id and u.disabled_at is null
       where w.business_id = $1 and w.address = $2`, [businessId, address]);
    return row ? { userId: row.user_id, name: row.name, role: row.role, lang: row.language } : null;
  }, businessId);
}

// ── Sending and remembering ───────────────────────────────────────────

/**
 * Where a team member's replies come from: the business's own number, or
 * Bila Matata's line (numbers.ts). On a line several teams share, each
 * message starts with the business's name, so nobody mixes them up.
 */
async function lineTo(ctx: WhatsappContext, business: Business, address: string): Promise<{ target: { version: string; phoneNumberId: string; accessToken: string }; heading: string } | null> {
  const line = await teamLineFor(business.id);
  if (!line) return null;
  const target = { version: ctx.whatsapp.graphVersion, phoneNumberId: line.connection.phoneNumberId, accessToken: line.connection.accessToken };
  const shared = line.shared || (business.id === STUDIO.businessId && (await lineTeamsOf(business.id, address)).some((team) => team.businessId !== business.id && !team.moved));
  return { target, heading: shared ? `*${business.name}*\n` : "" };
}

async function reply(ctx: WhatsappContext, business: Business, staff: Staff | null, address: string, text: string): Promise<void> {
  const line = await lineTo(ctx, business, address);
  if (!line) return;
  const { target } = line;
  for (const part of splitMessage(toWhatsappText(line.heading + text))) {
    const sent = await sendText(target, address, part);
    if (!sent.ok) {
      console.warn(`[owner] ${business.id}: a reply to a team member wasn't sent`);
      break;
    }
  }
  if (staff) await remember(business.id, staff.userId, "zaina", text, null);
}

const confirmQuestion = (staff: Staff | null) => tr(staff, `Reply YES to apply it or NO to cancel (within ${CHANGE_MINUTES} minutes).`, `Jibu NDIO kuhifadhi au HAPANA kuacha (ndani ya dakika ${CHANGE_MINUTES}).`);

/** A question with buttons to tap (a tap sends the button's title); the plain question if they aren't accepted. */
async function replyButtons(ctx: WhatsappContext, business: Business, staff: Staff, address: string, body: string, buttons: Array<{ id: string; title: string }>): Promise<void> {
  const line = await lineTo(ctx, business, address);
  if (!line) return;
  const { target } = line;
  const shown = toWhatsappText(line.heading + body);
  if (shown.length <= 1024 && (await sendButtons(target, address, shown, buttons)).ok) {
    await remember(business.id, staff.userId, "zaina", body, null);
    return;
  }
  return reply(ctx, business, staff, address, body);
}

/** A change to confirm, with WhatsApp's own YES and NO buttons; typed YES or NO works the same. */
async function replyConfirm(ctx: WhatsappContext, business: Business, staff: Staff, address: string, lead: string, summary: string): Promise<void> {
  const line = await lineTo(ctx, business, address);
  if (!line) return;
  const { target } = line;
  const body = `${lead ? `${lead}\n\n` : ""}${summary}\n\n${tr(staff, `Tap YES to apply it, or NO to cancel (within ${CHANGE_MINUTES} minutes).`, `Bonyeza NDIO kuhifadhi, au HAPANA kuacha (ndani ya dakika ${CHANGE_MINUTES}).`)}`;
  const shown = toWhatsappText(line.heading + body);
  if (shown.length <= 1024) {
    const sent = await sendButtons(target, address, shown, staff.lang === "sw" ? [{ id: "change-yes", title: "NDIO" }, { id: "change-no", title: "HAPANA" }] : [{ id: "change-yes", title: "YES" }, { id: "change-no", title: "NO" }]);
    if (sent.ok) {
      await remember(business.id, staff.userId, "zaina", body, null);
      return;
    }
  }
  // Too long for buttons, or they weren't accepted: the same words, to type YES or NO.
  return reply(ctx, business, staff, address, `${lead ? `${lead}\n\n` : ""}${summary}\n\n${confirmQuestion(staff)}`);
}

/** WhatsApp's own list to choose from; a plain list of the rows if it isn't accepted. */
async function replyList(ctx: WhatsappContext, business: Business, staff: Staff, address: string, body: string, button: string, rows: Array<{ id: string; title: string; description: string }>): Promise<void> {
  const line = await lineTo(ctx, business, address);
  if (!line) return;
  const { target } = line;
  const sent = await sendList(target, address, toWhatsappText(line.heading + body), button, rows);
  if (sent.ok) {
    await remember(business.id, staff.userId, "zaina", `${body}\n${rows.map((row) => `• ${row.title}`).join("\n")}`, null);
    return;
  }
  return reply(ctx, business, staff, address, `${body}\n${rows.map((row) => `• ${row.title}: ${row.description}`).join("\n")}\n${tr(staff, "Send one of these.", "Tuma mojawapo ya haya.")}`);
}

/** Keeps a message; false when WhatsApp sent this one before. */
async function remember(businessId: string, userId: string, role: "owner" | "zaina", content: string, messageId: string | null): Promise<boolean> {
  return inBusiness(async (_db, client) => (await client.query(
    "insert into owner_messages (business_id, user_id, role, content, message_id) values ($1, $2, $3, $4, $5) on conflict do nothing returning id",
    [businessId, userId, role, content.slice(0, 4000), messageId])).rowCount === 1, businessId);
}

// ── The entry point, from the WhatsApp webhook ────────────────────────

/** True when a message is for the team's assistant (a link code, or a linked team member), and it's handled here. */
export async function takeOwnerMessage(ctx: WhatsappContext, business: Business, message: InboundMessage): Promise<boolean> {
  const link = message.kind === "text" && message.text ? LINK.exec(message.text) : null;
  if (link) {
    void runForBusiness(business.id, () => linkFrom(ctx, business, message.from, link[1])).catch((error) => console.error("[owner] linking failed:", error));
    return true;
  }
  // Bila Matata's own number is also the team line of businesses without their own yet.
  if (business.id === STUDIO.businessId && (await routeOnLine(ctx, business, message))) return true;
  const staff = await staffForNumber(business.id, message.from);
  if (!staff) return false;
  // They wrote: the next 24 hours of WhatsApp alerts to them are free (team-alerts.ts).
  await openAlertWindow(business.id, message.from).catch((error) => console.error("[owner] alert window not kept:", error));
  void runForBusiness(business.id, () => answerOwner(ctx, business, staff, message)).catch((error) => console.error("[owner] answering failed:", error));
  return true;
}

/**
 * Links the number to whoever's code it is, in that business: their user id;
 * who already has the number there, when it's someone else's; or null.
 */
async function linkIn(businessId: string, code: string, address: string, userId?: string): Promise<string | { takenBy: string } | null> {
  return inBusiness(async (_db, client) => {
    const { rows: [row] } = await client.query<{ user_id: string }>(
      "select user_id from staff_whatsapp where business_id = $1 and link_code = $2 and link_expires_at > now() and ($3::uuid is null or user_id = $3)", [businessId, code, userId ?? null]);
    if (!row) return null;
    // A number belongs to one team member at a time. Someone who has left lets go of it; someone
    // still on the team keeps it (the owner trying an attendant's code on their own phone), and the
    // code stays good for the right phone.
    await client.query(
      `update staff_whatsapp w set address = null where w.business_id = $1 and w.address = $2 and w.user_id <> $3
         and not exists (select 1 from staff_memberships m where m.business_id = w.business_id and m.user_id = w.user_id)`, [businessId, address, row.user_id]);
    const { rows: [holder] } = await client.query<{ name: string }>(
      "select u.name from staff_whatsapp w join staff_users u on u.id = w.user_id where w.business_id = $1 and w.address = $2 and w.user_id <> $3", [businessId, address, row.user_id]);
    if (holder) return { takenBy: holder.name };
    await client.query("update staff_whatsapp set address = $3, linked_at = now(), line_chosen_at = now(), link_code = null, link_expires_at = null where business_id = $1 and user_id = $2", [businessId, row.user_id, address]);
    return row.user_id;
  }, businessId);
}

async function linkFrom(ctx: WhatsappContext, line: Business, address: string, code: string): Promise<void> {
  const verdict = await consumeLimits([{ key: `owner-link:${line.id}:${address}`, limit: 5, windowSeconds: 3600 }]);
  if (!verdict.allowed) return;
  let business = line;
  // On Bila Matata's number, a code can also be from a business that uses it as its team line.
  // A code that would fit both (one in a million) links nobody: a code must name one person.
  const owner = line.id === STUDIO.businessId ? await lineCodeOwner(code) : null;
  const ownCode = await inBusiness(async (_db, client) => (await client.query(
    "select 1 from staff_whatsapp where business_id = $1 and link_code = $2 and link_expires_at > now()", [line.id, code])).rowCount === 1, line.id);
  let linked: string | { takenBy: string } | null = null;
  if (ownCode && !owner) linked = await linkIn(line.id, code, address);
  else if (owner && !ownCode) {
    const other = await anyBusinessById(owner.businessId);
    linked = other ? await linkIn(other.id, code, address, owner.userId) : null;
    if (linked && other) business = other;
  }
  if (!linked) {
    await reply(ctx, line, null, address, "That code isn't valid or has expired. Ask for a new one: a manager can show it under Team, or tap the bell in the dashboard, then Link my WhatsApp number.");
    return;
  }
  if (typeof linked !== "string") {
    await reply(ctx, line, null, address, `This WhatsApp number is already ${linked.takenBy}'s at ${business.name}, so it wasn't changed. The code still works: send it from the new person's own phone. To give this number to someone else, unlink it first under Team.`);
    return;
  }
  const staff = await staffForNumber(business.id, address);
  if (!staff) {
    // Linked to someone not on the team (an admin's code): nothing would ever answer it, so it's undone and said.
    await inBusiness((_db, client) => client.query("update staff_whatsapp set address = null, linked_at = null, line_chosen_at = null where business_id = $1 and user_id = $2 and address = $3", [business.id, linked, address]), business.id);
    await reply(ctx, line, null, address, `That code is from an account that isn't on ${business.name}'s team, so this number wasn't linked. Add yourself under Team (your own email, as owner or manager), then get a new code.`);
    return;
  }
  await openAlertWindow(business.id, address).catch((error) => console.error("[owner] alert window not kept:", error));
  const shop = await shopFor(business, staff);
  const others = business.id === STUDIO.businessId || line.id === STUDIO.businessId
    ? (await lineTeamsOf(STUDIO.businessId, address)).filter((team) => !team.moved && team.businessId !== business.id)
    : [];
  const onLine = business.id !== line.id
    ? `\nThis is Bila Matata's WhatsApp, which ${business.name} uses for now: what you send here goes to ${business.name} only.`
    : "";
  const switching = others.length ? `\nThis number is on more than one team here: send SWITCH to change business.` : "";
  const hello = `Karibu, ${staff.name.split(" ")[0]}! `;
  await reply(ctx, business, staff, address, hello + (shop
    ? `Linked. This number now keeps ${business.name}'s shop book with Zaina. Send MENU to start, or a sale like "${shop.options.find((option) => option.active)?.name.toLowerCase() ?? "sold 1200"} ${shop.options.length ? "2 " : ""}cash". Nothing is saved until you tap YES.\nKwa Kiswahili, tuma KISWAHILI.`
    : `Linked. This number now manages ${business.name} with Zaina. Try "How many orders today?" or "Change the price of chicken to 450". Nothing changes until you reply YES.`) + onLine + switching);
}

/**
 * On Bila Matata's own number: a number linked to a business that uses it
 * as its team line reaches that business's team assistant, never the
 * studio's chat. Someone on several teams here (Bila Matata's own, a
 * butchery) is answered by the one chosen last, and SWITCH changes it.
 * False when it's for the studio itself (its own team or a customer).
 */
async function routeOnLine(ctx: WhatsappContext, line: Business, message: InboundMessage): Promise<boolean> {
  const teams = await lineTeamsOf(line.id, message.from);
  if (!teams.some((team) => team.businessId !== line.id)) return false;
  const live = teams.filter((team) => !team.moved);
  const named = await Promise.all(teams.map(async (team) => ({ team, business: await anyBusinessById(team.businessId) })));
  const nameOf = (team: LineTeam) => named.find((entry) => entry.team === team)?.business?.name ?? team.businessId;
  const say = async (text: string) => {
    const connection = await connectionFor(line.id);
    if (connection) await sendText({ version: ctx.whatsapp.graphVersion, phoneNumberId: connection.phoneNumberId, accessToken: connection.accessToken }, message.from, toWhatsappText(text));
  };
  // Every team it reached here has its own number now: pointed there, nothing else.
  if (!live.length) {
    const moved = teams.find((team) => team.moved)!;
    await say(`${nameOf(moved)} now has its own WhatsApp number${moved.ownNumber ? `: ${moved.ownNumber}` : ""}. Please send your messages there; your number is already linked, so just write.`);
    return true;
  }
  const text = message.kind === "text" ? (message.text ?? "").trim() : "";
  if (live.length > 1) {
    if (SWITCH.test(text)) {
      const connection = await connectionFor(line.id);
      if (!connection) return true;
      const target = { version: ctx.whatsapp.graphVersion, phoneNumberId: connection.phoneNumberId, accessToken: connection.accessToken };
      const rows = live.map((team, index) => ({ id: `line-${index}`, title: nameOf(team).slice(0, 24), description: index === 0 ? "Answering now" : "Tap to switch" }));
      const sent = await sendList(target, message.from, "Which business? Your messages here go to the one you choose, until you switch again.", "Choose", rows);
      if (!sent.ok) await say(`Which business? Send its name:\n${live.map((team) => `• ${nameOf(team)}`).join("\n")}`);
      return true;
    }
    const said = text.toLowerCase();
    const picked = said ? live.find((team) => nameOf(team).toLowerCase() === said || nameOf(team).slice(0, 24).toLowerCase() === said) : undefined;
    if (picked) {
      await inBusiness((_db, client) => client.query("update staff_whatsapp set line_chosen_at = now() where business_id = $1 and user_id = $2", [picked.businessId, picked.userId]), picked.businessId);
      await say(`*${nameOf(picked)}*\nNow on ${nameOf(picked)}. Send MENU to start. To change, send SWITCH.`);
      return true;
    }
  }
  const current = live[0];
  if (current.businessId === line.id) return false;
  const business = named.find((entry) => entry.team === current)?.business;
  if (!business) return false;
  const staff = await staffForNumber(business.id, message.from);
  if (!staff) return false;
  await openAlertWindow(business.id, message.from).catch((error) => console.error("[owner] alert window not kept:", error));
  void runForBusiness(business.id, () => answerOwner(ctx, business, staff, message)).catch((error) => console.error("[owner] answering failed:", error));
  return true;
}

async function answerOwner(ctx: WhatsappContext, business: Business, staff: Staff, message: InboundMessage): Promise<void> {
  const text = (message.text ?? "").trim();
  if (!(await remember(business.id, staff.userId, "owner", text || `(${message.kind})`, message.messageId))) return;
  const address = message.from;
  if (!text) return reply(ctx, business, staff, address, "I can read text messages here for now.");

  if (THANKS.test(text)) return;

  // ON and OFF: their WhatsApp alerts, decided here (never by the model).
  if (ALERTS_ON.test(text) || ALERTS_OFF.test(text)) {
    const on = ALERTS_ON.test(text);
    await setWhatsappAlerts(business.id, staff.userId, { on });
    return reply(ctx, business, staff, address, on
      ? `WhatsApp alerts for ${business.name} are on, free for the next 24 hours. I'll remind you before they pause; just reply ON again.`
      : `WhatsApp alerts for ${business.name} are off. Reply ON to turn them back on.`);
  }

  // YES and NO are the server's to decide, for the change waiting for this person.
  if (YES.test(text) || NO.test(text)) {
    const change = await pendingChange(business.id, staff.userId);
    if (!change) return reply(ctx, business, staff, address, tr(staff, "There's nothing waiting for a yes or no. Tell me what you'd like to change.", "Hakuna kinachosubiri NDIO au HAPANA. Niambie unachotaka kufanya, au tuma MENYU."));
    if (NO.test(text)) {
      await decide(business.id, change.id, "cancelled", "Cancelled by NO");
      return reply(ctx, business, staff, address, tr(staff, "Cancelled: nothing was changed.", "Imeachwa: hakuna kilichobadilika."));
    }
    // A question still waiting for its answer (a number, how it was paid): asked again, with its buttons.
    if (change.kind === "shop" && isGuide(change.payload)) {
      const shop = await shopFor(business, staff);
      return shop ? sendShop(ctx, business, staff, address, guideAgain(staff, change.payload, shop, business)) : reply(ctx, business, staff, address, change.summary);
    }
    // The shop book's entries: an attendant saves their own (src/shop/whatsapp.ts checks what each needs).
    if (change.kind === "shop") {
      // Two YES taps at once save it once: a delivery or money out has nothing else to tell them apart.
      if (!(await claimChange(business.id, change.id))) return reply(ctx, business, staff, address, tr(staff, "Already saved: one tap is enough.", "Imeshahifadhiwa: kubonyeza mara moja kunatosha."));
      const result = await applyShopChange(business, change.payload, staff, change.id).catch((error) => {
        console.error(`[owner] ${business.id}: saving a shop book entry failed:`, error);
        return { ok: false, message: "Something went wrong, so nothing was saved. Please try again, or use the dashboard." };
      });
      await settleChange(business.id, change.id, result.ok ? "applied" : "failed", result.message);
      return reply(ctx, business, staff, address, result.message);
    }
    if (ROLE_RANK[staff.role as keyof typeof ROLE_RANK] < ROLE_RANK.manager) {
      await decide(business.id, change.id, "failed", "Needs a manager");
      return reply(ctx, business, staff, address, "Only a manager or the owner can make changes. Nothing was changed.");
    }
    const result = await applyChange(business, change, staff.userId).catch((error) => {
      console.error(`[owner] ${business.id}: applying a change failed:`, error);
      return { ok: false, message: "Something went wrong, so nothing was changed. Please try again, or use the dashboard." };
    });
    await decide(business.id, change.id, result.ok ? "applied" : "failed", result.message);
    return reply(ctx, business, staff, address, result.message);
  }

  // The shop book, where it's on: the menu, its read-outs and the counter's short messages, without the model.
  const shop = await shopFor(business, staff);
  let note: string | null = null;
  if (shop) {
    // Answering one of the morning count's or the close's questions, or how a sale was paid.
    const waiting = await pendingChange(business.id, staff.userId);
    if (waiting?.kind === "shop" && isGuide(waiting.payload)) {
      const step = await answerGuide(business, staff, waiting.payload, text, shop);
      if (step?.kind === "apply") return applyAnswered(ctx, business, staff, address, waiting.id, step.prepared);
      // Ended without anything to save (a shelf checked, a problem said): the question closes.
      if (step?.kind === "done" && !step.prepared.ok) await decide(business.id, waiting.id, "cancelled", "Answered");
      if (step) return sendShop(ctx, business, staff, address, step);
      await decide(business.id, waiting.id, "cancelled", "Another message came instead");
      // A sale left waiting for its payment isn't saved: said, so it isn't thought to be.
      note = unpaidNote(staff, waiting.payload);
    } else {
      // "cash" or "credit Jose" while a sale waits for YES: that sale, paid this way, asked again.
      const amended = waiting?.kind === "shop" ? await amendSale(business, staff, waiting.payload, text, shop) : null;
      if (amended) return sendShop(ctx, business, staff, address, amended);
      // Or one whose question ran out of time since they last wrote: said once.
      note = await expiredUnpaid(business.id, staff);
    }
    const answered = await shopReply(business, staff, text, shop);
    if (answered) return sendShop(ctx, business, staff, address, answered, note);
  }

  const answer = await runAssistant(ctx, business, staff, shop);
  const lead = [note, answer.text].filter(Boolean).join("\n\n");
  if (answer.guide) return sendShop(ctx, business, staff, address, answer.guide, lead || null);
  if (answer.summary) return replyConfirm(ctx, business, staff, address, lead, answer.summary);
  return reply(ctx, business, staff, address, lead);
}

/** A sale whose payment question expired unanswered (in the last day), told once: what wasn't saved. */
async function expiredUnpaid(businessId: string, staff: Staff): Promise<string | null> {
  const payload = await inBusiness(async (_db, client) => (await client.query<{ payload: unknown }>(
    `update owner_changes set result = 'Expired unanswered: they were told' where id = (
       select id from owner_changes where business_id = $1 and user_id = $2 and kind = 'shop' and status = 'expired'
         and result is null and payload->>'flow' = 'pay' and decided_at > now() - interval '1 day'
       order by created_at desc limit 1) returning payload`, [businessId, staff.userId])).rows[0]?.payload ?? null, businessId);
  return payload ? unpaidNote(staff, payload) : null;
}

/**
 * The tap that answered how a sale was paid is its confirmation: saved now,
 * keyed to the question it answered, so a second tap (or WhatsApp sending it
 * twice) saves it once.
 */
async function applyAnswered(ctx: WhatsappContext, business: Business, staff: Staff, address: string, changeId: string, prepared: Prepared): Promise<void> {
  if (!prepared.ok) {
    await decide(business.id, changeId, "failed", prepared.message);
    return reply(ctx, business, staff, address, prepared.message);
  }
  if (!(await claimChange(business.id, changeId))) return reply(ctx, business, staff, address, tr(staff, "Already saved: one tap is enough.", "Imeshahifadhiwa: kubonyeza mara moja kunatosha."));
  const result = await applyShopChange(business, prepared.payload, staff, changeId).catch((error) => {
    console.error(`[owner] ${business.id}: saving a shop book entry failed:`, error);
    return { ok: false, message: "Something went wrong, so nothing was saved. Please try again, or use the dashboard." };
  });
  await settleChange(business.id, changeId, result.ok ? "applied" : "failed", result.message);
  return reply(ctx, business, staff, address, result.message);
}

/** The shop book's answer, sent the WhatsApp way: a list, buttons, a question, or text; note (if any) goes first. */
/** Without the shop book: what it is, and where it's switched on, so a count or a sale isn't half-promised. */
const SHOP_OFF = "The shop book (the counter's morning count, sales, deliveries, cash and the close) is off for this business, so none of those can be recorded here. If they send one, say so plainly and that a manager or the owner switches it on in the dashboard: Settings → What you offer → Run the business; it then works here at once. Meanwhile prepare_stock_change can still mark an item out of stock, back in, or how many are left on the online menu.";

async function sendShop(ctx: WhatsappContext, business: Business, staff: Staff, address: string, answer: ShopReply | GuideStep, note: string | null = null): Promise<void> {
  const first = (text: string) => (note ? `${note}\n\n${text}` : text);
  switch (answer.kind) {
    case "menu": return replyList(ctx, business, staff, address, first(answer.body), answer.button, answer.rows);
    case "text": return reply(ctx, business, staff, address, first(answer.text));
    case "ask":
      await savePending(business.id, staff.userId, answer.prepared);
      return answer.buttons ? replyButtons(ctx, business, staff, address, first(answer.prepared.summary), answer.buttons) : reply(ctx, business, staff, address, first(answer.prepared.summary));
    case "prepared":
    case "done":
      if (!answer.prepared.ok) return reply(ctx, business, staff, address, first(answer.prepared.message));
      await savePending(business.id, staff.userId, answer.prepared);
      return replyConfirm(ctx, business, staff, address, note ?? "", answer.prepared.summary);
    case "apply": {
      // Answered outside a waiting question (not expected): saved under its own record, as a YES would be.
      if (!answer.prepared.ok) return reply(ctx, business, staff, address, first(answer.prepared.message));
      const id = await savePending(business.id, staff.userId, answer.prepared);
      return applyAnswered(ctx, business, staff, address, id, answer.prepared);
    }
  }
}

/** A free reminder to team members on their linked numbers, only where WhatsApp's free 24 hours are open (they wrote in the last 23). */
export async function nudgeTeam(ctx: WhatsappContext, business: Business, userIds: string[], text: (staff: Staff) => string): Promise<number> {
  if (!userIds.length) return 0;
  const rows = await inBusiness(async (_db, client) => (await client.query<{ user_id: string; address: string; name: string; role: string; language: Lang | null }>(
    `select w.user_id, w.address, u.name, m.role, w.language from staff_whatsapp w
     join staff_memberships m on m.business_id = w.business_id and m.user_id = w.user_id
     join staff_users u on u.id = w.user_id and u.disabled_at is null
     where w.business_id = $1 and w.user_id = any($2::uuid[]) and w.address is not null
       and exists (select 1 from owner_messages o where o.business_id = w.business_id and o.user_id = w.user_id and o.role = 'owner' and o.created_at > now() - interval '23 hours')`,
    [business.id, userIds])).rows, business.id);
  for (const row of rows) {
    const staff = { userId: row.user_id, name: row.name, role: row.role, lang: row.language };
    await reply(ctx, business, staff, row.address, text(staff));
  }
  return rows.length;
}

// ── Zaina as the team's assistant ─────────────────────────────────────

const declarations: FunctionDeclaration[] = [
  { name: "business_numbers", description: "Orders, payments, bookings, chats and requests for a period, from the records.", parameters: { type: Type.OBJECT, properties: { period: { type: Type.STRING, enum: ["today", "yesterday", "this_week", "this_month"] } }, required: ["period"] } },
  { name: "find_items", description: "Catalogue items matching words (or all, without), with their ids, prices and stock.", parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING } } } },
  { name: "list_orders", description: "Orders: those waiting for the team, those in progress, or today's.", parameters: { type: Type.OBJECT, properties: { which: { type: Type.STRING, enum: ["needs_you", "in_progress", "today"] } }, required: ["which"] } },
  { name: "delivery_settings", description: "The delivery areas and their fees, collection, the smallest order.", parameters: { type: Type.OBJECT, properties: {} } },
  { name: "prepare_price_change", description: "Prepare a new price for a catalogue item (its id from find_items). Shows what changes; applied only if they reply YES.", parameters: { type: Type.OBJECT, properties: { item_id: { type: Type.STRING }, price: { type: Type.NUMBER, description: "The new price, in the item's currency (450, not 45000)." } }, required: ["item_id", "price"] } },
  { name: "prepare_stock_change", description: "Prepare an item going out of stock or back in, or how many are left. Applied only if they reply YES.", parameters: { type: Type.OBJECT, properties: { item_id: { type: Type.STRING }, in_stock: { type: Type.BOOLEAN }, left: { type: Type.INTEGER, description: "How many are left, if they said." } }, required: ["item_id"] } },
  { name: "prepare_new_item", description: "Prepare a new product or service in the catalogue. Applied only if they reply YES.", parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING }, price: { type: Type.NUMBER }, price_max: { type: Type.NUMBER, description: "Only for a range: the highest price." }, unit: { type: Type.STRING, description: "What the price is per: per plate, per kg, per person." }, section: { type: Type.STRING }, description: { type: Type.STRING } }, required: ["name", "price"] } },
  { name: "prepare_closed_days", description: "Prepare marking days as full (no bookings offered), like \"we're fully booked tomorrow\". Applied only if they reply YES.", parameters: { type: Type.OBJECT, properties: { from: { type: Type.STRING, description: "The first full day, YYYY-MM-DD." }, until: { type: Type.STRING, description: "The first day open again, YYYY-MM-DD (the next day, for one day)." }, reason: { type: Type.STRING } }, required: ["from"] } },
  { name: "whats_on", description: "What's on: today's specials and events, what's coming up, and every week's, with their ids.", parameters: { type: Type.OBJECT, properties: {} } },
  { name: "prepare_whats_on", description: "Prepare posting to What's on: today's special, an event (karaoke tonight, a live band on Friday), an offer. Guests see it on the business's page and Zaina tells them about it. Applied only if they reply YES.", parameters: { type: Type.OBJECT, properties: { text: { type: Type.STRING, description: "What's on, in their words, up to 200 characters" }, date: { type: Type.STRING, description: "The day, YYYY-MM-DD (today if not given)" }, until: { type: Type.STRING, description: "The last day, YYYY-MM-DD, for a run of days" }, weekday: { type: Type.INTEGER, description: "For every week: 0 Sunday to 6 Saturday (no date then)" } }, required: ["text"] } },
  { name: "prepare_remove_whats_on", description: "Prepare taking something down from What's on (its id from whats_on). Applied only if they reply YES.", parameters: { type: Type.OBJECT, properties: { id: { type: Type.STRING } }, required: ["id"] } },
  { name: "prepare_delivery_area_change", description: "Prepare removing a delivery area, adding one, or changing its fee. Applied only if they reply YES.", parameters: { type: Type.OBJECT, properties: { action: { type: Type.STRING, enum: ["remove", "add", "change_fee"] }, area: { type: Type.STRING }, fee: { type: Type.NUMBER } }, required: ["action", "area"] } },
];

const PREPARERS: Record<string, (business: Business, args: any) => Promise<Prepared>> = {
  prepare_price_change: preparePrice,
  prepare_stock_change: prepareStock,
  prepare_new_item: prepareNewItem,
  prepare_closed_days: prepareClosedDays,
  prepare_delivery_area_change: prepareDeliveryArea,
  prepare_whats_on: prepareWhatsOn,
  prepare_remove_whats_on: prepareRemoveWhatsOn,
};

/** A period in the business's time: [from, to). */
async function periodBounds(business: Business, period: string): Promise<{ from: Date; to: Date; label: string }> {
  return inBusiness(async (_db, client) => {
    const unit = period === "this_week" ? "week" : period === "this_month" ? "month" : "day";
    const { rows: [row] } = await client.query<{ start: Date }>(
      `select (date_trunc($2, now() at time zone $1) - case when $3 then interval '1 day' else interval '0' end) at time zone $1 as start`,
      [business.timeZone, unit, period === "yesterday"]);
    const to = period === "yesterday" ? new Date(row.start.getTime() + 86_400_000) : new Date();
    return { from: row.start, to, label: period.replace("_", " ") };
  }, business.id);
}

async function runTool(business: Business, staff: Staff, name: string, args: any, made: Made, shop: ShopCatalog | null = null): Promise<unknown> {
  if (shop && (name === "shop_book" || name.startsWith("prepare_shop_"))) {
    const { result, prepared, guide } = await runShopTool(business, staff, name, args, shop);
    if (guide) made.guide = guide;
    if (!prepared) return result;
    await savePending(business.id, staff.userId, prepared);
    made.summary = prepared.summary;
    return { ok: true, prepared: prepared.summary, next_step: "Tell them in one short line what you've prepared. The summary and the YES/NO buttons are added by the system: don't repeat them, and never say it's saved." };
  }
  if (PREPARERS[name]) {
    if (ROLE_RANK[staff.role as keyof typeof ROLE_RANK] < ROLE_RANK.manager) return { ok: false, error: "needs_manager", message: "Only a manager or the owner can make changes." };
    const prepared = await PREPARERS[name](business, args);
    if (!prepared.ok) return prepared;
    await savePending(business.id, staff.userId, prepared);
    made.summary = prepared.summary;
    return { ok: true, prepared: prepared.summary, next_step: "Tell them in one short line what you've prepared. The summary and the YES/NO question are added to your message by the system: don't repeat them, and never say it's done." };
  }
  if (name === "whats_on") {
    const today = localDay(business.timeZone);
    return { ok: true, today, entries: (await listWhatsOn(business)).map((entry) => ({ id: entry.id, text: entry.text, when: whenOf(entry, today) })) };
  }
  if (name === "find_items") {
    const items = await listPriceItems(business.id, { activeOnly: true });
    const query = typeof args?.query === "string" ? args.query.trim() : "";
    const found = query ? matchPriceItems(items, query) : items.slice(0, 30);
    return { ok: true, items: found.slice(0, 15).map((item) => ({ id: item.id, name: item.name, price: priceText(item), in_stock: item.available && item.stockQuantity !== 0, ...(item.stockQuantity !== null ? { left: item.stockQuantity } : {}), ...(item.source === "feed" ? { from_your_system: true } : {}) })) };
  }
  if (name === "delivery_settings") {
    const settings = await getOrderSettings(business.id);
    return { ok: true, delivery: settings.delivery, areas: settings.zones.map((zone) => ({ area: zone.name, fee: zone.feeMinor ? formatMoney(zone.feeMinor, "KES") : "free" })), collection: settings.collection ? settings.collectionPoint ?? "yes" : "no", smallest_order: settings.minimumMinor ? formatMoney(settings.minimumMinor, "KES") : "none" };
  }
  if (name === "list_orders") {
    const which = args?.which === "in_progress" ? "status in ('awaiting_payment', 'confirmed', 'out_for_delivery', 'ready_for_collection')"
      : args?.which === "today" ? "created_at >= (date_trunc('day', now() at time zone $2) at time zone $2)"
        : "(status = 'requested' or conflict is not null or exists (select 1 from payments p where p.business_id = orders.business_id and p.order_id = orders.id and p.method = 'mpesa_code' and p.status = 'pending'))";
    const rows = await inBusiness(async (_db, client) => (await client.query(
      `select reference, status, customer_name, lines, total_minor, currency, fulfilment, zone, created_at from orders where business_id = $1 and ${which} order by created_at desc limit 10`,
      [business.id, business.timeZone])).rows, business.id);
    return { ok: true, orders: rows.map((row: any) => ({ reference: row.reference, status: row.status.replace(/_/g, " "), customer: row.customer_name, items: row.lines.map((line: any) => `${line.quantity} × ${line.name}`).join(", "), total: formatMoney(Number(row.total_minor), row.currency), how: row.fulfilment === "delivery" ? `delivery to ${row.zone}` : "collection" })) };
  }
  if (name === "business_numbers") {
    const { from, to, label } = await periodBounds(business, String(args?.period ?? "today"));
    const numbers = await inBusiness(async (_db, client) => (await client.query(
      `select
         (select count(*)::int from orders where business_id = $1 and created_at >= $2 and created_at < $3) as orders,
         (select count(*)::int from orders where business_id = $1 and created_at >= $2 and created_at < $3 and status in ('confirmed', 'out_for_delivery', 'ready_for_collection', 'completed')) as orders_confirmed,
         (select count(*)::int from orders where business_id = $1 and created_at >= $2 and created_at < $3 and status = 'awaiting_payment') as orders_waiting_payment,
         (select count(*)::int from bookings where business_id = $1 and created_at >= $2 and created_at < $3) as bookings,
         (select count(*)::int from bookings where business_id = $1 and created_at >= $2 and created_at < $3 and status = 'confirmed') as bookings_confirmed,
         (select count(*)::int from chat_sessions where business_id = $1 and created_at >= $2 and created_at < $3 and not preview) as chats,
         (select count(*)::int from leads where business_id = $1 and created_at >= $2 and created_at < $3) as requests,
         (select coalesce(json_agg(json_build_object('currency', currency, 'minor', minor)), '[]') from (
            select currency, sum(amount_minor) as minor from payments where business_id = $1 and status = 'succeeded' and settled_at >= $2 and settled_at < $3 group by currency) p) as paid`,
      [business.id, from, to])).rows[0], business.id);
    return {
      ok: true, period: label,
      orders: { placed: numbers.orders, confirmed: numbers.orders_confirmed, waiting_for_payment: numbers.orders_waiting_payment },
      bookings: { made: numbers.bookings, confirmed: numbers.bookings_confirmed },
      chats: numbers.chats, requests: numbers.requests,
      verified_payments: (numbers.paid as Array<{ currency: string; minor: number }>).map((entry) => formatMoney(Number(entry.minor), entry.currency)),
      note: "verified_payments are payments that settled; say so, and don't add anything else to them.",
    };
  }
  return { ok: false, error: "unknown_tool" };
}

async function systemPrompt(business: Business, staff: Staff, shop: ShopCatalog | null): Promise<string> {
  const settings = await getBusinessSettings(business.id);
  const { enabled } = await businessCapabilities(business);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone }).format(new Date());
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: business.timeZone, weekday: "long" }).format(new Date());
  return [
    `You are Zaina, helping the team of ${settings?.displayName ?? business.name} run the business from WhatsApp. You're talking to ${staff.name.split(" ")[0]}, ${staff.role === "owner" ? "the owner" : `a ${staff.role}`}. Today is ${weekday} ${today} (${business.timeZone}).`,
    `It offers: ${enabled.join(", ") || "answers only"}.`,
    "Answer questions with the read tools: never guess a number. Payments that settled are verified; nothing else is revenue.",
    "When they ask to change something, find what it applies to (find_items for an item's id) and prepare it with the matching prepare_ tool. Nothing changes until they reply YES: never say a change is done. One change at a time.",
    "Today's specials, events and offers (\"Karaoke tonight from 8pm\", \"Today's special: grilled tilapia 1200\", \"Live band every Friday\"): prepare_whats_on, with their words as the text (only tidied: capitals, spelling, KSh before a price). Tonight or today is today's date; a weekday is the next one, or every week when they say every. To take one down, find it with whats_on.",
    ROLE_RANK[staff.role as keyof typeof ROLE_RANK] < ROLE_RANK.manager ? "They can ask questions but can't make changes: changes need a manager or the owner." : "",
    shop ? SHOP_INSTRUCTIONS : ROLE_RANK[staff.role as keyof typeof ROLE_RANK] >= ROLE_RANK.agent && !(await getBook(business.id)).enabled ? SHOP_OFF : "",
    // Their language is set (MENU, then Language): every reply in it, never a mix.
    staff.lang === "sw" ? "Reply in Kiswahili, in short simple words, even when they mix in English or Sheng." : staff.lang === "en" ? "Reply in English, in short simple words, even when they mix in Kiswahili or Sheng: never switch language in a reply." : "Reply in the language of their last message, in short simple words; never mix two languages in one reply.",
    "Write only the message for them: never your own reasoning or plans, and never talk about them as \"the user\".",
    "If something can't be done here (photos, rooms, staff, payments), say where in the dashboard it is. Reply briefly, in their language (English or Swahili).",
  ].filter(Boolean).join("\n");
}

type Made = { summary: string | null; guide?: GuideStep };

/**
 * Only the message for them: a small model sometimes thinks out loud in its
 * reply ("The user gave two quantities… Let's ask for the cash"). Those notes
 * are cut, up to their last sentence, wherever they mention "the user".
 */
export function messageOnly(raw: string): string {
  const text = raw.trim();
  if (!/\b(the user|user's|the person)\b/i.test(text)) return text;
  const sentences = text.match(/[^.!?\n]+(?:[.!?]+|\n|$)/g) ?? [text];
  const NOTE = /\b(the user|user's|the person)\b|^\s*(let's|let me (ask|check|see|think)|i should|i need to|i will|i'll (ask|check)|usually|so,? (i|we)|okay,|ok,)\b/i;
  let cut = -1;
  sentences.forEach((sentence, index) => { if (NOTE.test(sentence)) cut = index; });
  console.warn("[owner] the model's own notes were cut from a reply");
  return sentences.slice(cut + 1).join("").trim();
}

async function runAssistant(ctx: WhatsappContext, business: Business, staff: Staff, shop: ShopCatalog | null): Promise<{ text: string; summary: string | null; guide?: GuideStep }> {
  const history = await inBusiness(async (_db, client) => (await client.query<{ role: string; content: string }>(
    "select role, content from (select id, role, content from owner_messages where business_id = $1 and user_id = $2 order by id desc limit 12) t order by id", [business.id, staff.userId])).rows, business.id);
  const contents: any[] = history.map((row) => ({ role: row.role === "owner" ? "user" : "model", parts: [{ text: row.content }] }));
  const made: Made = { summary: null };
  let text = "";
  try {
    const config = { systemInstruction: await systemPrompt(business, staff, shop), tools: [{ functionDeclarations: shop ? [...declarations, ...shopDeclarations] : declarations }] };
    for (let round = 0; round < 4; round += 1) {
      const thinking = thinkingConfigFor(ctx.engine.model, ctx.engine.thinking);
      const request = { model: ctx.engine.model, contents, config: { ...(round < 3 ? config : { systemInstruction: config.systemInstruction }), ...thinking } };
      const response: any = await ctx.engine.ai.models.generateContent(request).catch((error: unknown) => {
        if (!refusedThinking(ctx.engine.model, error, Boolean(thinking))) throw error;
        return ctx.engine.ai.models.generateContent({ ...request, config: round < 3 ? config : { systemInstruction: config.systemInstruction } });
      });
      const content = response.candidates?.[0]?.content;
      const calls = (content?.parts ?? []).filter((part: any) => part.functionCall);
      if (!calls.length) {
        text = messageOnly(response.text ?? "");
        break;
      }
      contents.push(content);
      const parts: any[] = [];
      for (const part of calls) {
        const result = await runTool(business, staff, part.functionCall.name, part.functionCall.args ?? {}, made, shop).catch((error) => {
          console.error(`[owner] ${business.id}: ${part.functionCall.name} failed:`, error);
          return { ok: false, error: "failed" };
        });
        parts.push({ functionResponse: { name: part.functionCall.name, response: { result } } });
      }
      contents.push({ role: "user", parts });
    }
  } catch (error) {
    console.error(`[owner] ${business.id}: the assistant failed:`, error);
    text = "Sorry, I couldn't do that just now. Please try again in a minute.";
  }
  // The question asked one step at a time comes from the server, as it is.
  if (made.guide) return { text: "", summary: null, guide: made.guide };
  // The change and its question come from the server, word for word, whatever the model said;
  // the model's line above it only if it adds something (not the summary again, not "tap YES").
  if (made.summary) return { text: text.length <= 240 && !/\b(yes|ndio|ndiyo|gusa|bonyeza|tap|confirm)\b/i.test(text) ? text : "", summary: made.summary };
  const first = catalogFirst(shop);
  return { text: text || (shop
    ? tr(staff, `I didn't catch that. A sale: "${shopExample(shop)}". Stock that came in: "received ${first} 30". Or send MENU.`, `Sijaelewa. Mauzo: "${shopExample(shop)}". Mzigo ulioingia: "tumepokea ${first} 30". Au tuma MENYU.`)
    : "Sorry, I didn't get that. You can ask about today's orders, or tell me a price, stock or delivery change."), summary: null };
}

const catalogFirst = (shop: ShopCatalog | null) => shop?.items.find((item) => item.active)?.name.toLowerCase() ?? "beef";

/** The team's tools, for the studio's help chat in the dashboard (src/studio/client-help.ts): the same checks, the same pending changes. */
export { declarations as ownerToolDeclarations, runTool as runOwnerTool };
export type { Staff as OwnerStaff };
