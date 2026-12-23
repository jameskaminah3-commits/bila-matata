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

import { sendTestWhatsappAlert, setWhatsappAlerts, whatsappAlertState } from "../conversations/team-alerts.ts";
import type { Express, NextFunction, Request, Response } from "express";
import type { PlatformConfig } from "../config.ts";
import { getNumber, hasSharedLine } from "../channels/whatsapp/numbers.ts";
import { STUDIO } from "../studio/brand.ts";
import { inBusiness } from "../db/tenant.ts";
import { requireBusinessRole, requireStaff, staffOf } from "../staff/auth.ts";
import { linkedNumber, newLinkCode, unlinkNumber } from "./assistant.ts";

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
  const view = async (businessId: string, userId: string) => {
    const [mine, line] = await Promise.all([linkedNumber(businessId, userId), lineOf(businessId)]);
    return {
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
  app.get(`${base}/owner-changes`, staff, requireBusinessRole("manager"), handle(async (req, res) => {
    const { business } = staffOf(req);
    const rows = await inBusiness(async (_db, client) => (await client.query(
      `select c.id, c.kind, c.summary, c.status, c.result, c.created_at, c.decided_at, u.name as by
       from owner_changes c join staff_users u on u.id = c.user_id where c.business_id = $1 order by c.created_at desc limit 50`, [business!.id])).rows, business!.id);
    res.json({ changes: rows });
  }));
}
