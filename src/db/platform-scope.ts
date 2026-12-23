// src/db/platform-scope.ts
//
// The platform's own work across businesses, on the owner connection (which
// row-level security doesn't limit): staff identities and sign-in, the list
// of a person's businesses, and creating businesses. Nothing here reads a
// business's conversations or data.

import { and, eq, isNull, sql } from "drizzle-orm";
import { ownerDb } from "./platform-db.ts";
import {
  businessSettings,
  businesses,
  staffMemberships,
  staffPushSubscriptions,
  staffUsers,
  type BusinessStatus,
  type BusinessType,
  type PauseReason,
  type StaffedHours,
  type StaffRole,
  type StaffUser,
} from "./schema.ts";
import { workingType, type BusinessTier } from "./schema.ts";

export async function findStaffByEmail(email: string): Promise<StaffUser | undefined> {
  const [row] = await ownerDb().select().from(staffUsers).where(eq(staffUsers.email, email.trim().toLowerCase())).limit(1);
  return row;
}

export async function getStaffUser(id: string): Promise<StaffUser | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const [row] = await ownerDb().select().from(staffUsers).where(eq(staffUsers.id, id)).limit(1);
  return row;
}

export async function createStaffUser(input: { email: string; name: string; passwordHash: string; isPlatformAdmin?: boolean }): Promise<StaffUser> {
  const [row] = await ownerDb()
    .insert(staffUsers)
    .values({
      email: input.email.trim().toLowerCase(),
      name: input.name.trim(),
      passwordHash: input.passwordHash,
      isPlatformAdmin: input.isPlatformAdmin ?? false,
    })
    .returning();
  return row;
}

/** A new password signs the person out everywhere. */
export async function setStaffPassword(userId: string, passwordHash: string): Promise<void> {
  await ownerDb()
    .update(staffUsers)
    .set({ passwordHash, tokenVersion: sql`${staffUsers.tokenVersion} + 1`, updatedAt: new Date() })
    .where(eq(staffUsers.id, userId));
}

/**
 * A new password from an emailed link, only while the link is current: the
 * account's token version and email are still the link's (so a link works
 * once, even with two uses at the same moment). It signs the person out
 * everywhere, and confirms the email the link reached.
 */
export async function resetStaffPassword(input: { userId: string; tokenVersion: number; email: string; passwordHash: string }): Promise<StaffUser | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(input.userId)) return undefined;
  const [row] = await ownerDb().update(staffUsers)
    .set({
      passwordHash: input.passwordHash,
      tokenVersion: sql`${staffUsers.tokenVersion} + 1`,
      emailVerifiedAt: sql`coalesce(${staffUsers.emailVerifiedAt}, now())`,
      updatedAt: new Date(),
    })
    .where(and(
      eq(staffUsers.id, input.userId),
      eq(staffUsers.tokenVersion, input.tokenVersion),
      eq(staffUsers.email, input.email),
      isNull(staffUsers.disabledAt),
    ))
    .returning();
  return row;
}

/** The businesses a person works for, as what, whether each is live yet, and why one is paused. */
export async function membershipsOf(userId: string): Promise<Array<{ businessId: string; businessName: string; role: StaffRole; businessType: BusinessType; kind: BusinessType; tier: BusinessTier; businessStatus: BusinessStatus; pauseReason: PauseReason | null }>> {
  const rows = await ownerDb()
    .select({ businessId: staffMemberships.businessId, businessName: businesses.name, role: staffMemberships.role, kind: businesses.businessType, tier: businesses.tier, businessStatus: businesses.status, pauseReason: businesses.pauseReason })
    .from(staffMemberships)
    .innerJoin(businesses, eq(businesses.id, staffMemberships.businessId))
    .where(eq(staffMemberships.userId, userId));
  // businessType is what the business works as on its tier (the dashboard's sections follow it); kind is what it is.
  return rows.map((row) => ({ ...row, businessType: workingType({ businessType: row.kind, tier: row.tier }) }));
}

/**
 * A new business, its settings and its first owner, all or nothing: a
 * business is never left without an owner. The owner is an existing account
 * (found by email) or a new one.
 */
export async function createBusinessWithOwner(input: {
  business: {
    id: string;
    name: string;
    publicKey: string;
    allowedOrigins: string[];
    timeZone: string;
    dailyTokenCap: number;
    retentionDays: number;
    businessType: BusinessType;
    tier?: BusinessTier;
  };
  owner: { email: string; name: string; passwordHash: string | null };
}): Promise<StaffUser> {
  return ownerDb().transaction(async (tx) => {
    // The platform team's businesses are live from the start, and that start is remembered (pausing and resuming one keeps it live).
    await tx.insert(businesses).values({ ...input.business, wentLiveAt: new Date() });
    await tx.insert(businessSettings).values({ businessId: input.business.id, displayName: input.business.name });
    const email = input.owner.email.trim().toLowerCase();
    let [owner] = await tx.select().from(staffUsers).where(eq(staffUsers.email, email)).limit(1);
    if (!owner) {
      if (!input.owner.passwordHash) throw new Error("A new owner needs a password");
      [owner] = await tx.insert(staffUsers).values({ email, name: input.owner.name.trim(), passwordHash: input.owner.passwordHash }).returning();
    }
    await tx.insert(staffMemberships).values({ businessId: input.business.id, userId: owner.id, role: "owner" });
    return owner;
  });
}

/** A business's owners: who they are, and whether one is one of the studio's admins. */
export async function ownersOf(businessId: string): Promise<Array<{ id: string; email: string; name: string; isPlatformAdmin: boolean }>> {
  return ownerDb()
    .select({ id: staffUsers.id, email: staffUsers.email, name: staffUsers.name, isPlatformAdmin: staffUsers.isPlatformAdmin })
    .from(staffMemberships)
    .innerJoin(staffUsers, eq(staffUsers.id, staffMemberships.userId))
    .where(and(eq(staffMemberships.businessId, businessId), eq(staffMemberships.role, "owner")));
}

/**
 * A business handed to its own owner (an existing account, or a new one):
 * they become its owner, and the studio's admins stop being its members (they
 * still reach every business from Bila Matata → Businesses), so it never
 * shows among an admin's own businesses. All or nothing.
 */
export async function handOverBusiness(businessId: string, owner: { email: string; name: string; passwordHash: string | null }): Promise<{ owner: StaffUser; removedAdmins: number }> {
  return ownerDb().transaction(async (tx) => {
    const email = owner.email.trim().toLowerCase();
    let [user] = await tx.select().from(staffUsers).where(eq(staffUsers.email, email)).limit(1);
    if (!user) {
      if (!owner.passwordHash) throw new Error("A new owner needs a password");
      [user] = await tx.insert(staffUsers).values({ email, name: owner.name.trim(), passwordHash: owner.passwordHash }).returning();
    }
    if (user.isPlatformAdmin) throw new Error("An admin can't be a business's owner");
    await tx.insert(staffMemberships).values({ businessId, userId: user.id, role: "owner" })
      .onConflictDoUpdate({ target: [staffMemberships.businessId, staffMemberships.userId], set: { role: "owner" } });
    const removed = await tx.delete(staffMemberships)
      .where(and(eq(staffMemberships.businessId, businessId), sql`${staffMemberships.userId} in (select id from staff_users where is_platform_admin)`))
      .returning({ userId: staffMemberships.userId });
    return { owner: user, removedAdmins: removed.length };
  });
}

// ── Alerts on a person's phones and browsers ─────────────────────────
// Subscriptions belong to the person, not to one business: written here on
// their behalf; each business reads only its own people's (row-level security).

export async function savePushSubscription(userId: string, subscription: { endpoint: string; p256dh: string; auth: string }, userAgent: string | null): Promise<void> {
  await ownerDb()
    .insert(staffPushSubscriptions)
    .values({ userId, ...subscription, userAgent })
    .onConflictDoUpdate({
      target: staffPushSubscriptions.endpoint,
      set: { userId, p256dh: subscription.p256dh, auth: subscription.auth, userAgent, createdAt: new Date() },
    });
}

/** Removes a subscription: the person's own (turning alerts off), or any that the push service says is gone. */
export async function deletePushSubscription(endpoint: string, userId?: string): Promise<boolean> {
  const where = userId
    ? and(eq(staffPushSubscriptions.endpoint, endpoint), eq(staffPushSubscriptions.userId, userId))
    : eq(staffPushSubscriptions.endpoint, endpoint);
  const rows = await ownerDb().delete(staffPushSubscriptions).where(where).returning({ id: staffPushSubscriptions.id });
  return rows.length > 0;
}

export async function markPushSubscriptionUsed(endpoint: string): Promise<void> {
  await ownerDb().update(staffPushSubscriptions).set({ lastUsedAt: new Date() }).where(eq(staffPushSubscriptions.endpoint, endpoint));
}

export async function pushSubscriptionCount(userId: string): Promise<number> {
  const [row] = await ownerDb().select({ count: sql<number>`count(*)::int` }).from(staffPushSubscriptions).where(eq(staffPushSubscriptions.userId, userId));
  return row?.count ?? 0;
}

// ── The business directory, changed by the business's own people ─────
// The directory is read-only to the service (a business must not lift its
// own model budget), so the few fields a business runs itself change here,
// after the route has checked the person's role.

export type DirectoryPatch = {
  allowedOrigins?: string[];
  timeZone?: string;
  staffedHours?: StaffedHours | null;
  unclaimedTimeoutMinutes?: number;
};

export async function updateBusinessDirectory(businessId: string, patch: DirectoryPatch): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await ownerDb().update(businesses).set({ ...patch, updatedAt: new Date() }).where(eq(businesses.id, businessId));
}

// ── Self-serve (Phase 5) ──────────────────────────────────────────────

/**
 * A business that signed up itself: setting up (onboarding) until it goes
 * live, with its settings and its first owner, whose email isn't confirmed
 * yet. All or nothing.
 */
export async function createSelfServeBusiness(input: {
  business: { id: string; name: string; publicKey: string; allowedOrigins: string[]; timeZone: string; dailyTokenCap: number; retentionDays: number; businessType: BusinessType; websiteUrl: string | null };
  owner: { email: string; name: string; passwordHash: string };
}): Promise<StaffUser> {
  return ownerDb().transaction(async (tx) => {
    const { websiteUrl, ...business } = input.business;
    await tx.insert(businesses).values({ ...business, status: "onboarding", source: "self_serve" });
    await tx.insert(businessSettings).values({ businessId: business.id, displayName: business.name, websiteUrl });
    const [owner] = await tx.insert(staffUsers).values({
      email: input.owner.email.trim().toLowerCase(), name: input.owner.name.trim(), passwordHash: input.owner.passwordHash, emailVerifiedAt: null,
    }).returning();
    await tx.insert(staffMemberships).values({ businessId: business.id, userId: owner.id, role: "owner" });
    return owner;
  });
}

/** Confirms a person's email, if it's still the email the link was for. */
export async function confirmStaffEmail(userId: string, email: string): Promise<StaffUser | undefined> {
  const [row] = await ownerDb().update(staffUsers)
    .set({ emailVerifiedAt: sql`coalesce(${staffUsers.emailVerifiedAt}, now())`, updatedAt: new Date() })
    .where(and(eq(staffUsers.id, userId), eq(staffUsers.email, email.trim().toLowerCase())))
    .returning();
  return row;
}

/**
 * Moves a business between setting up, live and paused (by the platform
 * team, unless billing says otherwise). Going live the first time is
 * remembered.
 */
export async function setBusinessStatus(businessId: string, status: BusinessStatus, pauseReason: PauseReason = "platform"): Promise<void> {
  await ownerDb().update(businesses)
    .set({
      status,
      pauseReason: status === "paused" ? pauseReason : null,
      ...(status === "active" ? { wentLiveAt: sql`coalesce(${businesses.wentLiveAt}, now())` } : {}),
      updatedAt: new Date(),
    })
    .where(eq(businesses.id, businessId));
}

/**
 * The teams a WhatsApp number was linked to with the LINK code from the
 * person's own dashboard (staff_whatsapp), while they still belong to the
 * team and their account is open: how the studio's Zaina recognises a
 * client on its WhatsApp (src/studio/client-help.ts). Across businesses, so
 * by the platform's own connection; it returns only ids, newest link first.
 */
export async function linkedTeamsOf(address: string): Promise<Array<{ businessId: string; userId: string }>> {
  if (!/^[0-9]{8,15}$/.test(address)) return [];
  const result = await ownerDb().execute(sql`
    select sw.business_id, sw.user_id from staff_whatsapp sw
    join staff_memberships m on m.business_id = sw.business_id and m.user_id = sw.user_id
    join staff_users u on u.id = sw.user_id
    join businesses b on b.id = sw.business_id
    where sw.address = ${address} and sw.linked_at is not null and u.disabled_at is null
    order by sw.linked_at desc
    limit 5`);
  return (result.rows as Array<{ business_id: string; user_id: string }>).map((row) => ({ businessId: row.business_id, userId: row.user_id }));
}

/**
 * Opens (or closes, with null) an account's sign-in without the emailed code,
 * for an app store's review. Only the owner of exactly this one business, and
 * never an admin: a review login can't reach any other business.
 */
export async function setReviewSignIn(businessId: string, email: string, until: Date | null): Promise<{ ok: true } | { ok: false; status: number; error: string; message: string }> {
  const [user] = await ownerDb().select().from(staffUsers).where(eq(staffUsers.email, email.trim().toLowerCase())).limit(1);
  if (!user) return { ok: false, status: 404, error: "no_account", message: "No account has that email." };
  if (until && user.isPlatformAdmin) return { ok: false, status: 409, error: "admin_account", message: "An admin's own account always uses the emailed code." };
  const memberships = (await ownerDb().execute(sql`select business_id, role from staff_memberships where user_id = ${user.id}`)).rows as Array<{ business_id: string; role: string }>;
  if (until && (memberships.length !== 1 || memberships[0].business_id !== businessId || memberships[0].role !== "owner")) {
    return { ok: false, status: 409, error: "not_review_account", message: "Use an account that owns this business and no other: make one just for the review." };
  }
  if (!until && !memberships.some((membership) => membership.business_id === businessId)) return { ok: false, status: 404, error: "no_account", message: "That account isn't on this business." };
  await ownerDb().update(staffUsers).set({ reviewSignInUntil: until, updatedAt: new Date() }).where(eq(staffUsers.id, user.id));
  return { ok: true };
}

/** The accounts open for review now, by their one business: shown on the admins' Businesses list. */
/** The businesses whose shop book is on (src/shop): for the admin's list. */
export async function shopBooksOn(): Promise<Set<string>> {
  const rows = (await ownerDb().execute(sql`select business_id from shop_books where enabled`)).rows as Array<{ business_id: string }>;
  return new Set(rows.map((row) => row.business_id));
}

export async function reviewSignIns(now = new Date()): Promise<Map<string, { email: string; until: Date }>> {
  const rows = (await ownerDb().execute(sql`
    select m.business_id, u.email, u.review_sign_in_until as until from staff_users u join staff_memberships m on m.user_id = u.id
    where u.review_sign_in_until > ${now} and not u.is_platform_admin`)).rows as Array<{ business_id: string; email: string; until: Date | string }>;
  return new Map(rows.map((row) => [row.business_id, { email: row.email, until: new Date(row.until) }]));
}

// ── Bila Matata's WhatsApp as a business's team line ─────────────────

/** The businesses granted Bila Matata's WhatsApp as their team line: for the admin's list. */
export async function sharedLinesOn(): Promise<Set<string>> {
  const rows = (await ownerDb().execute(sql`select business_id from whatsapp_shared_line`)).rows as Array<{ business_id: string }>;
  return new Set(rows.map((row) => row.business_id));
}

/** Granted or taken away, by a platform admin. */
export async function setSharedLine(businessId: string, on: boolean, userId: string): Promise<void> {
  await ownerDb().execute(on
    ? sql`insert into whatsapp_shared_line (business_id, granted_by) values (${businessId}, ${userId}) on conflict (business_id) do nothing`
    : sql`delete from whatsapp_shared_line where business_id = ${businessId}`);
}

export type LineTeam = { businessId: string; userId: string; at: Date; ownNumber: string | null; moved: boolean };

/**
 * The teams a number reaches on the line business's own WhatsApp: the line
 * business's team itself, and every business granted the line where this
 * number was linked with a code (newest choice first). A business that has
 * since connected its own number is marked moved, with that number, so the
 * person is pointed to it. Only linked, current team members.
 */
export async function lineTeamsOf(lineBusinessId: string, address: string): Promise<LineTeam[]> {
  if (!/^[0-9]{8,15}$/.test(address)) return [];
  const result = await ownerDb().execute(sql`
    select sw.business_id, sw.user_id, coalesce(sw.line_chosen_at, sw.linked_at) as at,
           n.display_phone_number, (n.status = 'active') as own
    from staff_whatsapp sw
    join staff_memberships m on m.business_id = sw.business_id and m.user_id = sw.user_id
    join staff_users u on u.id = sw.user_id and u.disabled_at is null
    left join whatsapp_numbers n on n.business_id = sw.business_id
    where sw.address = ${address} and sw.linked_at is not null
      and (sw.business_id = ${lineBusinessId} or exists (select 1 from whatsapp_shared_line s where s.business_id = sw.business_id))
    order by coalesce(sw.line_chosen_at, sw.linked_at) desc
    limit 10`);
  return (result.rows as Array<{ business_id: string; user_id: string; at: Date | string; display_phone_number: string | null; own: boolean | null }>).map((row) => ({
    businessId: row.business_id, userId: row.user_id, at: new Date(row.at),
    ownNumber: row.business_id !== lineBusinessId && row.own ? row.display_phone_number : null,
    moved: row.business_id !== lineBusinessId && Boolean(row.own),
  }));
}

/** Whose live link code this is, among the businesses on the line without their own number (none if it's ambiguous). */
export async function lineCodeOwner(code: string): Promise<{ businessId: string; userId: string } | null> {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const result = await ownerDb().execute(sql`
    select sw.business_id, sw.user_id from staff_whatsapp sw
    join whatsapp_shared_line s on s.business_id = sw.business_id
    where sw.link_code = ${code} and sw.link_expires_at > now()
      and not exists (select 1 from whatsapp_numbers n where n.business_id = sw.business_id and n.status = 'active')
    limit 2`);
  const rows = result.rows as Array<{ business_id: string; user_id: string }>;
  return rows.length === 1 ? { businessId: rows[0].business_id, userId: rows[0].user_id } : null;
}
