// src/leads/open-lead.ts
//
// One lead per chat and subject. When Zaina passes on a chat's request again
// (the customer added a dish, corrected their number, picked another time),
// the lead that chat left is brought up to date instead of a second one, and
// the team isn't alerted twice. Only a lead of the same kind, about the same
// thing, is added to: a room request and then a food order in one chat are
// two leads, and the team hears of each. A lead the team has already followed up
// (contacted, won or lost), or one older than three hours, isn't added to:
// a request after that is a new one.

import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { leads, type LeadKind } from "../db/schema.ts";
import { inBusiness } from "../db/tenant.ts";

const OPEN_FOR_MS = 3 * 60 * 60_000;

type NewLead = typeof leads.$inferInsert & { businessId: string; sessionId: string };

/** Lines of both notes, each once, in order. */
function joinNotes(...notes: Array<string | null | undefined>): string | null {
  const lines = [...new Set(notes.flatMap((note) => (note ?? "").split("\n")).map((line) => line.trim()).filter(Boolean))];
  return lines.length ? lines.join("\n").slice(0, 2000) : null;
}

/**
 * Saves a chat's lead: adds to the one of the same kind and topic this chat
 * left still open, or starts one. `merged` is true when it added to one, so
 * the caller alerts the team only for a new lead.
 */
export async function saveChatLead(input: NewLead & { kind: LeadKind }, now = new Date()): Promise<{ id: number; merged: boolean }> {
  return inBusiness(async (db, client) => {
    // Two messages of one chat at once can't both start a lead.
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [`lead:${input.businessId}:${input.sessionId}`]);
    const [open] = await db.select().from(leads).where(and(
      eq(leads.businessId, input.businessId),
      eq(leads.sessionId, input.sessionId),
      eq(leads.kind, input.kind),
      input.topic ? eq(leads.topic, input.topic) : isNull(leads.topic),
      eq(leads.status, "new"),
      gte(leads.createdAt, new Date(now.getTime() - OPEN_FOR_MS)),
    )).orderBy(desc(leads.createdAt)).limit(1);
    if (!open) {
      const [row] = await db.insert(leads).values(input).returning({ id: leads.id });
      return { id: row.id, merged: false };
    }
    // The newest words lead; what was asked before stays in the notes unless the new words already say it.
    const before = open.interest?.trim();
    const after = input.interest?.trim() || null;
    const earlier = before && after && !after.toLowerCase().includes(before.toLowerCase()) ? `Earlier in this chat: ${before}` : null;
    const timeChanged = input.callbackAt !== undefined && (input.callbackAt?.getTime() ?? null) !== (open.callbackAt?.getTime() ?? null);
    await db.update(leads).set({
      name: input.name || open.name,
      email: input.email ?? open.email,
      phone: input.phone ?? open.phone,
      interest: after ?? open.interest,
      notes: joinNotes(open.notes, earlier, input.notes),
      spot: open.spot ?? input.spot ?? null,
      ...(input.callbackAt !== undefined ? { callbackAt: input.callbackAt } : {}),
      ...(input.callbackWindow !== undefined ? { callbackWindow: input.callbackWindow } : {}),
      // A new time is reminded of again.
      ...(timeChanged ? { callbackRemindedAt: null } : {}),
      updatedAt: now,
    }).where(eq(leads.id, open.id));
    return { id: open.id, merged: true };
  }, input.businessId);
}
