// src/owner/routes.ts
//
// Managing the business from WhatsApp, set up in the dashboard, under
// /v1/staff/businesses/:businessId:
//
//   GET    /my-whatsapp       my linked number, or the code waiting to link it, and the business's number
//                             (Bila Matata's, shared_line, when the business uses that as its team line)
//   POST   /my-whatsapp       a new code to send from my phone ("LINK 123456")
//   DELETE /my-whatsapp       unlink my number
//   GET    /owner-changes     the changes made (or not) from WhatsApp, newest first        manager
//   POST   /team/whatsapp                 add an attendant by name only, to join by WhatsApp      manager
//   POST   /team/:userId/whatsapp-code    a join code (and QR) for someone below me to scan        manager
//   DELETE /team/:userId/whatsapp         unlink their number (a lost or handed-on phone)          manager
//
// Joining by WhatsApp: the attendant scans the QR with their phone, WhatsApp
// opens with "LINK 123456" written to the business's number, and they tap
// Send. The code is good for a day and only for the phone that sends it; no
// email, password or dashboard. Such an attendant has a reserved address that
// goes nowhere (@whatsapp.invalid), can't sign in, and stays an attendant.

import { sendTestWhatsappAlert, setWhatsappAlerts, whatsappAlertState } from "../conversations/team-alerts.ts";
import type { Express, NextFunction, Request, Response } from "express";
import type { PlatformConfig } from "../config.ts";
import { getNumber, hasSharedLine } from "../channels/whatsapp/numbers.ts";
import { STUDIO } from "../studio/brand.ts";
import { inBusiness } from "../db/tenant.ts";
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createStaffUser } from "../db/platform-scope.ts";
import { staffMemberships } from "../db/schema.ts";
import { qrSvg } from "../frontdoor/qr.ts";
import { ROLE_RANK, requireBusinessRole, requireStaff, staffOf } from "../staff/auth.ts";
import { unknownPassword } from "../staff/password-links.ts";
import { linkedNumber, newLinkCode, unlinkNumber } from "./assistant.ts";

/** A join code lasts a day: long enough to reach the attendant, and only ever good from one phone. */
const JOIN_MINUTES = 24 * 60;

export function registerOwnerRoutes(app: Express, config: PlatformConfig): void {
  const staff = requireStaff(config.sessionTokenSecret);
  const base = "/v1/staff/businesses/:businessId";
  const handle = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      next(error);
    }
  };
  /** The business's own number, or Bila Matata's when it uses that as its team line (numbers.ts). */
  const lineOf = async (businessId: string) => {
    const number = await getNumber(businessId);
    if (number) return { number: number.displayPhoneNumber, shared: false, connected: true };
    if (!(await hasSharedLine(businessId))) return { number: null, shared: false, connected: false };
    const line = await getNumber(STUDIO.businessId);
    return line?.status === "active" ? { number: line.displayPhoneNumber ?? STUDIO.whatsappDisplay, shared: true, connected: true } : { number: null, shared: false, connected: false };
  };
  /** On the team (an admin can open any business without being on it, and WhatsApp only knows the team). */
  const onTeam = (businessId: string, userId: string) => inBusiness(async (_db, client) => (await client.query(
    "select 1 from staff_memberships where business_id = $1 and user_id = $2", [businessId, userId])).rowCount === 1, businessId);
  const view = async (businessId: string, userId: string) => {
    const [mine, line, team] = await Promise.all([linkedNumber(businessId, userId), lineOf(businessId), onTeam(businessId, userId)]);
    return {
      on_team: team,
      linked_number: mine.address ? `+${mine.address}` : null,
      code: mine.code,
      code_expires_at: mine.expiresAt,
      business_number: line.number,
      whatsapp_connected: line.connected,
      // Bila Matata's WhatsApp, until the business connects its own: messages come headed with its name.
      shared_line: line.shared,
      alerts: mine.address ? await whatsappAlertState(businessId, userId).then((a) => ({ on: a.on, paid: a.paid, free_until: a.freeUntil, sent_at: a.sentAt, error: a.error, error_at: a.errorAt })) : null,
    };
  };

  app.get(`${base}/my-whatsapp`, staff, requireBusinessRole("agent"), handle(async (req, res) => {
    const { business, user } = staffOf(req);
    res.json(await view(business!.id, user.id));
  }));
  app.post(`${base}/my-whatsapp`, staff, requireBusinessRole("agent"), handle(async (req, res) => {
    const { business, user } = staffOf(req);
    if (!(await lineOf(business!.id)).connected) return res.status(409).json({ error: "whatsapp_not_connected", message: "Connect the business's WhatsApp number first." });
    // A code an admin's phone could send, but that would reach nobody: said now, not after.
    if (!(await onTeam(business!.id, user.id))) return res.status(409).json({ error: "not_on_team", message: "You're signed in as a Bila Matata admin, not on this business's team, so its WhatsApp wouldn't know you. Add yourself under Team (your own email, as owner or manager), then link your number." });
    await newLinkCode(business!.id, user.id);
    res.status(201).json(await view(business!.id, user.id));
  }));
  app.delete(`${base}/my-whatsapp`, staff, requireBusinessRole("agent"), handle(async (req, res) => {
    const { business, user } = staffOf(req);
    await unlinkNumber(business!.id, user.id);
    res.json(await view(business!.id, user.id));
  }));
  // Urgent alerts on the person's own linked WhatsApp (team-alerts.ts), and a test to see it works.
  app.patch(`${base}/my-whatsapp`, staff, requireBusinessRole("agent"), handle(async (req, res) => {
    const { business, user } = staffOf(req);
    const on = req.body?.alerts;
    const paid = req.body?.paid;
    if ((on !== undefined && typeof on !== "boolean") || (paid !== undefined && typeof paid !== "boolean") || (on === undefined && paid === undefined)) {
      return res.status(400).json({ error: "invalid_alerts", message: "Say whether alerts are on (alerts) and whether paid ones are allowed (paid)." });
    }
    if (!(await setWhatsappAlerts(business!.id, user.id, { on, paid }))) return res.status(409).json({ error: "not_linked", message: "Link your WhatsApp number first." });
    res.json(await view(business!.id, user.id));
  }));
  app.post(`${base}/my-whatsapp/test-alert`, staff, requireBusinessRole("agent"), handle(async (req, res) => {
    const { business, user } = staffOf(req);
    const problem = await sendTestWhatsappAlert(business!, user.id);
    if (problem) return res.status(409).json({ error: "not_sent", message: problem, ...(await view(business!.id, user.id)) });
    res.json(await view(business!.id, user.id));
  }));
  // ── A manager joining an attendant up by WhatsApp ──────────────────────
  /** What the attendant needs: the message, where to send it, and a QR that opens WhatsApp with it written. */
  const joinView = async (businessId: string, userId: string, name: string, code: { code: string; expiresAt: Date }) => {
    const line = await lineOf(businessId);
    const digits = (line.number ?? "").replace(/\D/g, "");
    const message = `LINK ${code.code}`;
    const link = digits.length >= 8 ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : null;
    return { user_id: userId, name, message, expires_at: code.expiresAt, business_number: line.number, shared_line: line.shared, link, qr_svg: link ? qrSvg(link) : null };
  };
  /** Someone below me on this team, who can use WhatsApp (an attendant, or a manager for an owner). */
  const below = async (req: Request) => {
    const { business, role } = staffOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(String(req.params.userId))) return null;
    const [member] = await inBusiness((db) => db.select({ role: staffMemberships.role }).from(staffMemberships)
      .where(and(eq(staffMemberships.businessId, business!.id), eq(staffMemberships.userId, String(req.params.userId)))).limit(1));
    if (!member) return null;
    return ROLE_RANK[member.role] >= ROLE_RANK.agent && ROLE_RANK[member.role] < ROLE_RANK[role!] ? member : "forbidden" as const;
  };
  const NOT_CONNECTED = { error: "whatsapp_not_connected", message: "This business has no WhatsApp number yet: connect one under Settings → WhatsApp (or ask Bila Matata to share theirs)." };

  app.post(`${base}/team/whatsapp`, staff, requireBusinessRole("manager"), handle(async (req, res) => {
    const { business } = staffOf(req);
    const name = typeof req.body?.name === "string" ? req.body.name.trim().replace(/\s+/g, " ") : "";
    if (!name || name.length > 60) return res.status(400).json({ error: "name_required", message: "Their name, please (up to 60 letters)." });
    if (!(await lineOf(business!.id)).connected) return res.status(409).json(NOT_CONNECTED);
    // No email: a reserved address that never receives mail, and a password nobody knows.
    const user = await createStaffUser({ email: `wa-${randomBytes(10).toString("hex")}@whatsapp.invalid`, name, passwordHash: await unknownPassword() });
    await inBusiness((db) => db.insert(staffMemberships).values({ businessId: business!.id, userId: user.id, role: "agent" }));
    const code = await newLinkCode(business!.id, user.id, JOIN_MINUTES);
    console.log(`[team] ${business!.id}: ${staffOf(req).user.id} added an attendant to join by WhatsApp (${user.id})`);
    res.status(201).json(await joinView(business!.id, user.id, user.name, code));
  }));
  app.post(`${base}/team/:userId/whatsapp-code`, staff, requireBusinessRole("manager"), handle(async (req, res) => {
    const { business } = staffOf(req);
    const member = await below(req);
    if (!member) return res.status(404).json({ error: "not_found" });
    if (member === "forbidden") return res.status(403).json({ error: "forbidden", message: "Only for someone below you on the team: everyone else links their own number from the bell." });
    if (!(await lineOf(business!.id)).connected) return res.status(409).json(NOT_CONNECTED);
    const [user] = await inBusiness(async (_db, client) => (await client.query<{ name: string }>("select name from staff_users where id = $1", [req.params.userId])).rows);
    res.status(201).json(await joinView(business!.id, String(req.params.userId), user?.name ?? "", await newLinkCode(business!.id, String(req.params.userId), JOIN_MINUTES)));
  }));
  app.delete(`${base}/team/:userId/whatsapp`, staff, requireBusinessRole("manager"), handle(async (req, res) => {
    const { business } = staffOf(req);
    const member = await below(req);
    if (!member) return res.status(404).json({ error: "not_found" });
    if (member === "forbidden") return res.status(403).json({ error: "forbidden", message: "Only for someone below you on the team." });
    await unlinkNumber(business!.id, String(req.params.userId));
    res.json({ unlinked: true });
  }));

  app.get(`${base}/owner-changes`, staff, requireBusinessRole("manager"), handle(async (req, res) => {
    const { business } = staffOf(req);
    const rows = await inBusiness(async (_db, client) => (await client.query(
      `select c.id, c.kind, c.summary, c.status, c.result, c.created_at, c.decided_at, u.name as by
       from owner_changes c join staff_users u on u.id = c.user_id where c.business_id = $1 order by c.created_at desc limit 50`, [business!.id])).rows, business!.id);
    res.json({ changes: rows });
  }));
}
