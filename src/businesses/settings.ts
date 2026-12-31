// src/businesses/settings.ts
//
// How a business presents itself and what Zaina may pass on for it: its
// name, the assistant's name, how customers reach it, and which links and
// phone numbers can appear in replies. Kept inside the business (row-level
// security) and cached briefly.

import { eq } from "drizzle-orm";
import { businessSettings, cardDesigns, qrDestinations, type BusinessSettings, type CardDesign, type CardDetails, type QrDestination, type StayPosterWords, type VenuePayment, type CallToOrder, posterMarkers, type PosterMarker } from "../db/schema.ts";
import { inBusiness } from "../db/tenant.ts";

const CACHE_MS = Number(process.env.BUSINESS_CACHE_MS ?? "") || 30_000;
const cache = new Map<string, { at: number; settings: BusinessSettings | null }>();

export async function getBusinessSettings(businessId: string): Promise<BusinessSettings | null> {
  const hit = cache.get(businessId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.settings;
  const [row] = await inBusiness((db) => db.select().from(businessSettings).where(eq(businessSettings.businessId, businessId)).limit(1), businessId);
  cache.set(businessId, { at: Date.now(), settings: row ?? null });
  return row ?? null;
}

export type SettingsPatch = Partial<Pick<BusinessSettings,
  | "displayName" | "assistantName" | "about" | "contactPhone" | "contactPhoneDisplay" | "websiteUrl" | "supportEmail"
  | "allowedLinkHosts" | "allowedLinkHostSuffixes" | "defaultCurrency" | "widgetColor" | "widgetPosition" | "widgetGreeting" | "widgetWhatsapp" | "personaRole" | "brandTagline" | "menuStyle" | "logoHasName" | "titleFont" | "venuePayment" | "callToOrder" | "stayPerk" | "stayPoster" | "chatAvatar" | "frontDoor" | "qrDestination" | "cardDetails" | "industry" | "interview" | "websiteSync" | "capabilities" | "widgetSeen" | "catalogueFeed" | "orderSettings" | "customerRecognition" | "outreach">>;

const TEXT_FIELDS = ["displayName", "assistantName", "about", "contactPhone", "contactPhoneDisplay", "websiteUrl", "supportEmail"] as const;
const HOST_PATTERN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/;

/** Checks a patch sent by staff; returns the clean patch or the first problem. */
export function validateSettingsPatch(input: Record<string, unknown>): { ok: true; patch: SettingsPatch } | { ok: false; error: string } {
  const patch: SettingsPatch = {};
  for (const field of TEXT_FIELDS) {
    if (!(field in input)) continue;
    const value = input[field];
    if (value === null && field !== "displayName" && field !== "assistantName" && field !== "about") {
      (patch as Record<string, unknown>)[field] = null;
      continue;
    }
    if (typeof value !== "string" || value.length > (field === "about" ? 4000 : 200)) return { ok: false, error: `${field} must be text` };
    if ((field === "displayName" || field === "assistantName") && !value.trim()) return { ok: false, error: `${field} can't be empty` };
    (patch as Record<string, unknown>)[field] = value.trim();
  }
  if (typeof patch.contactPhone === "string" && !/^\+\d{7,15}$/.test(patch.contactPhone)) {
    return { ok: false, error: "contactPhone must be in international form, e.g. +254718475264" };
  }
  if (typeof patch.websiteUrl === "string" && !/^https:\/\/[^\s/]+/.test(patch.websiteUrl)) {
    return { ok: false, error: "websiteUrl must start with https://" };
  }
  if (typeof patch.supportEmail === "string" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(patch.supportEmail)) {
    return { ok: false, error: "supportEmail must be an email address" };
  }
  for (const field of ["allowedLinkHosts", "allowedLinkHostSuffixes"] as const) {
    if (!(field in input)) continue;
    const value = input[field];
    if (!Array.isArray(value) || value.length > 50 || !value.every((host) => typeof host === "string")) {
      return { ok: false, error: `${field} must be a list of host names` };
    }
    const hosts = value.map((host) => (host as string).trim().toLowerCase());
    const valid = field === "allowedLinkHosts"
      ? hosts.every((host) => HOST_PATTERN.test(host))
      : hosts.every((host) => host.startsWith(".") && HOST_PATTERN.test(host.slice(1)));
    if (!valid) return { ok: false, error: `${field} has an entry that isn't a host name` };
    patch[field] = hosts;
  }
  if ("defaultCurrency" in input) {
    if (input.defaultCurrency !== "USD" && input.defaultCurrency !== "KES") return { ok: false, error: "defaultCurrency must be USD or KES" };
    patch.defaultCurrency = input.defaultCurrency;
  }
  // The website widget's look and first words.
  if ("widgetColor" in input) {
    if (typeof input.widgetColor !== "string" || !/^#[0-9a-fA-F]{6}$/.test(input.widgetColor)) return { ok: false, error: "widgetColor is a colour like #0f766e" };
    patch.widgetColor = input.widgetColor.toLowerCase();
  }
  if ("widgetPosition" in input) {
    if (input.widgetPosition !== "right" && input.widgetPosition !== "left") return { ok: false, error: "widgetPosition is right or left" };
    patch.widgetPosition = input.widgetPosition;
  }
  if ("widgetGreeting" in input) {
    const greeting = input.widgetGreeting;
    if (greeting === null || greeting === "") patch.widgetGreeting = null;
    else if (typeof greeting !== "string" || greeting.length > 300) return { ok: false, error: "widgetGreeting is up to 300 characters" };
    else patch.widgetGreeting = greeting.trim();
  }
  if ("personaRole" in input) {
    const role = input.personaRole;
    if (role === null || role === "") patch.personaRole = null;
    else if (typeof role !== "string" || role.trim().length < 2 || role.trim().length > 60) return { ok: false, error: "personaRole is 2 to 60 characters, like guest experience host" };
    else patch.personaRole = role.trim().replace(/\s+/g, " ");
  }
  // The business's brand wherever Zaina speaks for it, and its own page on this service.
  if ("brandTagline" in input) {
    const tagline = input.brandTagline;
    if (tagline === null || tagline === "") patch.brandTagline = null;
    else if (typeof tagline !== "string" || tagline.trim().length < 2 || tagline.trim().length > 120) return { ok: false, error: "brandTagline is 2 to 120 characters" };
    else patch.brandTagline = tagline.trim().replace(/\s+/g, " ");
  }
  if ("stayPerk" in input) {
    const perk = input.stayPerk;
    if (perk === null || perk === "") patch.stayPerk = null;
    else if (typeof perk !== "string" || /[\u0000-\u001f<>]/.test(perk) || perk.trim().length < 2 || perk.trim().length > 100) return { ok: false, error: "stayPerk is 2 to 100 characters of plain text" };
    else patch.stayPerk = perk.trim().replace(/\s+/g, " ");
  }
  if ("stayPoster" in input) {
    const checked = checkStayPoster(input.stayPoster);
    if (!checked.ok) return { ok: false, error: checked.error };
    patch.stayPoster = checked.value;
  }
  if ("titleFont" in input) {
    if (!["classic", "roman", "elegant", "modern"].includes(input.titleFont as string)) return { ok: false, error: "titleFont is classic, roman, elegant or modern" };
    patch.titleFont = input.titleFont as "classic" | "roman" | "elegant" | "modern";
  }
  if ("venuePayment" in input) {
    const checked = checkVenuePayment(input.venuePayment);
    if (!checked.ok) return { ok: false, error: checked.error };
    patch.venuePayment = checked.value;
  }
  if ("callToOrder" in input) {
    const checked = checkCallToOrder(input.callToOrder);
    if (!checked.ok) return { ok: false, error: checked.error };
    patch.callToOrder = checked.value;
  }
  if ("logoHasName" in input) {
    if (typeof input.logoHasName !== "boolean") return { ok: false, error: "logoHasName is true or false" };
    patch.logoHasName = input.logoHasName;
  }
  if ("menuStyle" in input) {
    if (!["auto", "light", "dark", "backdrop"].includes(input.menuStyle as string)) return { ok: false, error: "menuStyle is auto, light, dark or backdrop" };
    patch.menuStyle = input.menuStyle as "auto" | "light" | "dark" | "backdrop";
  }
  if ("chatAvatar" in input) {
    if (input.chatAvatar !== "zaina" && input.chatAvatar !== "logo") return { ok: false, error: "chatAvatar is zaina or logo" };
    patch.chatAvatar = input.chatAvatar;
  }
  if ("frontDoor" in input) {
    if (typeof input.frontDoor !== "boolean") return { ok: false, error: "frontDoor is true or false" };
    patch.frontDoor = input.frontDoor;
  }
  if ("qrDestination" in input) {
    if (!qrDestinations.includes(input.qrDestination as QrDestination)) return { ok: false, error: "qrDestination is page, website or whatsapp" };
    patch.qrDestination = input.qrDestination as QrDestination;
  }
  if ("cardDetails" in input) {
    const card = checkCardDetails(input.cardDetails);
    if (!card.ok) return card;
    patch.cardDetails = card.value;
  }
  if ("widgetWhatsapp" in input) {
    if (typeof input.widgetWhatsapp !== "boolean") return { ok: false, error: "widgetWhatsapp is true or false" };
    patch.widgetWhatsapp = input.widgetWhatsapp;
  }
  return { ok: true, patch };
}

const CARD_LIMITS = { personName: 60, personTitle: 60, phone: 40, email: 120, website: 120, address: 120 } as const;

/** What a business card says: short single lines, each optional; a design from the list. */
export function checkCardDetails(input: unknown): { ok: true; value: CardDetails | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "cardDetails is an object" };
  const body = input as Record<string, unknown>;
  const design = body.design ?? "signature";
  if (!cardDesigns.includes(design as CardDesign)) return { ok: false, error: "cardDetails.design is signature, minimal or bold" };
  const value: CardDetails = { design: design as CardDesign, personName: null, personTitle: null, phone: null, email: null, website: null, address: null };
  for (const [field, limit] of Object.entries(CARD_LIMITS) as Array<[keyof typeof CARD_LIMITS, number]>) {
    const raw = body[field];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string") return { ok: false, error: `cardDetails.${field} is text` };
    const clean = raw.replace(/\s+/g, " ").trim();
    if (clean.length > limit) return { ok: false, error: `cardDetails.${field} is up to ${limit} characters` };
    value[field] = clean || null;
  }
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.email)) return { ok: false, error: "cardDetails.email must be an email address" };
  return { ok: true, value };
}

export async function updateBusinessSettings(businessId: string, patch: SettingsPatch, updatedBy: string | null): Promise<BusinessSettings> {
  const [row] = await inBusiness((db) => db
    .update(businessSettings)
    .set({ ...patch, updatedBy, updatedAt: new Date() })
    .where(eq(businessSettings.businessId, businessId))
    .returning(), businessId);
  cache.delete(businessId);
  if (!row) throw new Error(`No settings for business ${businessId}`);
  return row;
}

export async function createBusinessSettings(businessId: string, displayName: string): Promise<void> {
  await inBusiness((db) => db.insert(businessSettings).values({ businessId, displayName }).onConflictDoNothing(), businessId);
  cache.delete(businessId);
}

/** The reply rules the business's settings give: which links and numbers Zaina may pass on. */
export function replyRulesFor(settings: BusinessSettings | null): { allowedHosts: string[]; allowedHostSuffixes: string[]; officialPhones: string[]; officialNumbers: string[] } {
  const siteHost = (() => {
    try {
      return settings?.websiteUrl ? new URL(settings.websiteUrl).hostname.replace(/^www\./, "") : null;
    } catch {
      return null;
    }
  })();
  return {
    allowedHosts: [...new Set([...(settings?.allowedLinkHosts ?? []), ...(siteHost ? [siteHost] : [])])],
    allowedHostSuffixes: settings?.allowedLinkHostSuffixes ?? [],
    // Its contact phone (as stored and as shown: Zaina is given the shown one), and the number customers call to order.
    officialPhones: [settings?.contactPhone, settings?.contactPhoneDisplay, settings?.callToOrder?.phone].filter((value): value is string => Boolean(value)),
    // Its own M-Pesa till or Paybill (and account), as it shows them on its menu and cards: given with orders paid on delivery.
    officialNumbers: [settings?.venuePayment?.till, settings?.venuePayment?.paybill, settings?.venuePayment?.account].filter((value): value is string => Boolean(value)),
  };
}

/**
 * How customers order by phone: { phone, upfront, note }, or null for off.
 * The phone is optional (the contact phone is used), 9 to 15 digits with an
 * optional +; the note is up to 200 characters of plain text.
 */
export function checkCallToOrder(input: unknown): { ok: true; value: CallToOrder | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "callToOrder is { phone, upfront, note } or null" };
  const body = input as Record<string, unknown>;
  const phone = typeof body.phone === "string" ? body.phone.trim().replace(/\s+/g, " ") : body.phone ?? null;
  if (phone !== null && phone !== "" && (typeof phone !== "string" || !/^\+?[\d ()-]{9,22}$/.test(phone) || !/^\+?\d{9,15}$/.test(phone.replace(/[ ()-]/g, "")))) {
    return { ok: false, error: "The number to call to order doesn't look right: use digits, like 0712 345 678." };
  }
  if (body.upfront !== undefined && typeof body.upfront !== "boolean") return { ok: false, error: "callToOrder.upfront is true or false" };
  const note = typeof body.note === "string" ? body.note.trim().replace(/\s+/g, " ") : body.note ?? null;
  if (note !== null && note !== "" && (typeof note !== "string" || note.length > 200 || /[\u0000-\u001f<>]/.test(note))) {
    return { ok: false, error: "The note for ordering is up to 200 characters of plain text." };
  }
  return { ok: true, value: { phone: (phone as string | null) || null, upfront: body.upfront === true, note: (note as string | null) || null } };
}

/**
 * How guests pay at the place: a till (5 to 8 digits), or a Paybill (5 to 7
 * digits) with its account, and the name M-Pesa shows. Spaces are dropped
 * from the numbers; nothing at all clears it.
 */
export function checkVenuePayment(input: unknown): { ok: true; value: VenuePayment | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "venuePayment is { till, paybill, account, name } or null" };
  const body = input as Record<string, unknown>;
  const text = (key: string, max: number): string | null | false => {
    const value = body[key];
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") return false;
    const clean = value.replace(/\s+/g, " ").trim();
    return clean.length > max ? false : clean || null;
  };
  const digits = (key: string) => {
    const value = text(key, 20);
    return value === false || value === null ? value : value.replace(/[\s-]/g, "");
  };
  const till = digits("till");
  const paybill = digits("paybill");
  const account = text("account", 30);
  const name = text("name", 50);
  if (till === false || (till && !/^\d{5,8}$/.test(till))) return { ok: false, error: "The till number is 5 to 8 digits." };
  if (paybill === false || (paybill && !/^\d{5,7}$/.test(paybill))) return { ok: false, error: "The Paybill number is 5 to 7 digits." };
  if (account === false) return { ok: false, error: "The account is at most 30 characters." };
  if (name === false) return { ok: false, error: "The name is at most 50 characters." };
  if (account && !paybill) return { ok: false, error: "An account goes with a Paybill number." };
  if (!till && !paybill) return { ok: true, value: null };
  return { ok: true, value: { till: till || null, paybill: paybill || null, account: account || null, name: name || null } };
}

const POSTER_LIMITS = { eyebrow: 60, headline: 60, subhead: 180, call: 24 } as const;
/** Plain words for a poster: no markup or control characters, spaces tidied, a leading bullet mark dropped. */
const posterText = (value: unknown, limit: number): string | null | undefined => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || /[\u0000-\u001f<>]/.test(value)) return undefined;
  const text = value.replace(/^\s*[◆◇•·*\-–]+\s*/u, "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length <= limit ? text : undefined;
};

/** A stay poster's words, each optional; null (or nothing written) means the defaults. */
export function checkStayPoster(input: unknown): { ok: true; value: StayPosterWords | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "stayPoster is { eyebrow, headline, subhead, points, call, marker } or null" };
  const given = input as Record<string, unknown>;
  const value: StayPosterWords = {};
  for (const key of ["eyebrow", "headline", "subhead", "call"] as const) {
    const text = posterText(given[key], POSTER_LIMITS[key]);
    if (text === undefined) return { ok: false, error: `stayPoster.${key} is plain text up to ${POSTER_LIMITS[key]} characters` };
    if (text) value[key] = text;
  }
  if (given.marker !== undefined && given.marker !== null) {
    if (!posterMarkers.includes(given.marker as PosterMarker)) return { ok: false, error: `stayPoster.marker is one of ${posterMarkers.join(", ")}` };
    if (given.marker !== "number") value.marker = given.marker as PosterMarker;
  }
  if (given.points !== undefined && given.points !== null) {
    if (!Array.isArray(given.points) || given.points.length > 3) return { ok: false, error: "stayPoster.points is up to 3 lines" };
    const points: string[] = [];
    for (const point of given.points) {
      const text = posterText(point, 70);
      if (text === undefined) return { ok: false, error: "each of stayPoster.points is plain text up to 70 characters" };
      if (text) points.push(text);
    }
    if (points.length) value.points = points;
  }
  return { ok: true, value: Object.keys(value).length ? value : null };
}
