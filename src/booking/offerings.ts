// src/booking/offerings.ts
//
// What a business sells:
//   room_type  a place to stay's rooms (I11): how many identical rooms there
//              are, how many guests each sleeps, and nightly pricing rules.
//   service    an appointment (a haircut, a massage): its length, the time
//              after it before the stylist or chair is free again, its price,
//              and which resources can do it (none listed: any).
//   table      a restaurant's table booking (a dinner seating): its length,
//              the party sizes it takes, and a price if it has one.
// Each is booked instantly, on request or by enquiry (pricing.ts prices it).
// An offering with bookings is hidden, never deleted, so every booking keeps
// what it booked.

import { and, asc, eq, sql } from "drizzle-orm";
import { bookingModes, bookings, offeringResources, offerings, type BookingCurrency, type BookingMode, type BusinessType, type Offering, type OfferingKind } from "../db/schema.ts";
import { inBusiness } from "../db/tenant.ts";
import { formatMoney, toMinor } from "./money.ts";
import { fromNightly, validatePricingRules, validateSlotPricing, type PricingRules, type SlotPricing } from "./pricing.ts";

/** What a business of each type sells by default. */
export function offeringKindFor(businessType: BusinessType): OfferingKind {
  return businessType === "salon" ? "service" : businessType === "restaurant" ? "table" : "room_type";
}

export const isSlotKind = (kind: OfferingKind) => kind === "service" || kind === "table";

export type OfferingValues = {
  kind: OfferingKind;
  name: string;
  description: string;
  units: number;
  maxGuests: number;
  bookingMode: BookingMode;
  pricing: PricingRules | SlotPricing;
  status: "active" | "hidden";
  sortOrder: number;
  durationMinutes: number | null;
  bufferMinutes: number;
  minParty: number;
};

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/**
 * Checks an offering sent by staff: a room type, service or table booking
 * (kind, fixed once created). With `current`, missing fields keep their values.
 */
export function validateOffering(input: Record<string, unknown>, current?: OfferingValues, defaultKind: OfferingKind = "room_type"): { ok: true; value: OfferingValues } | { ok: false; error: string } {
  const pick = <T>(key: string, fallback: T | undefined) => (key in input ? input[key] : fallback);
  const kind = current?.kind ?? (input.kind ?? defaultKind);
  if (kind !== "room_type" && kind !== "service" && kind !== "table") return { ok: false, error: "kind is room_type, service or table" };
  const name = pick("name", current?.name);
  if (typeof name !== "string" || !name.trim() || name.trim().length > 120) return { ok: false, error: "name is 1 to 120 characters" };
  const description = pick("description", current?.description ?? "");
  if (typeof description !== "string" || description.length > 2000) return { ok: false, error: "description is up to 2000 characters" };
  if (kind !== "room_type") return validateSlotOffering(kind, input, current, name.trim(), description.trim());
  const units = pick("units", current?.units);
  if (!whole(units, 1, 500)) return { ok: false, error: "units is how many rooms of this type: 1 to 500" };
  const maxGuests = pick("max_guests", current?.maxGuests);
  if (!whole(maxGuests, 1, 50)) return { ok: false, error: "max_guests is how many guests one room sleeps: 1 to 50" };
  const bookingMode = pick("booking_mode", current?.bookingMode ?? "instant");
  if (!bookingModes.includes(bookingMode as BookingMode)) return { ok: false, error: `booking_mode is one of ${bookingModes.join(", ")}` };
  const status = pick("status", current?.status ?? "active");
  if (status !== "active" && status !== "hidden") return { ok: false, error: "status is active or hidden" };
  const sortOrder = pick("sort_order", current?.sortOrder ?? 0);
  if (!whole(sortOrder, -1000, 1000)) return { ok: false, error: "sort_order is a whole number" };
  const pricing = validatePricingRules(pick("pricing", current?.pricing), { maxGuests });
  if (!pricing.ok) return { ok: false, error: pricing.error };
  return {
    ok: true,
    value: {
      kind, name: name.trim(), description: description.trim(), units, maxGuests, bookingMode: bookingMode as BookingMode, pricing: pricing.rules, status, sortOrder,
      durationMinutes: null, bufferMinutes: 0, minParty: 1,
    },
  };
}

/** A service or table booking: its length, buffer, party sizes and price. */
function validateSlotOffering(kind: "service" | "table", input: Record<string, unknown>, current: OfferingValues | undefined, name: string, description: string): { ok: true; value: OfferingValues } | { ok: false; error: string } {
  const pick = <T>(key: string, fallback: T | undefined) => (key in input ? input[key] : fallback);
  const duration = pick("duration_minutes", current?.durationMinutes ?? undefined);
  if (!whole(duration, 5, 720)) return { ok: false, error: "duration_minutes is how long a booking lasts: 5 to 720" };
  const buffer = pick("buffer_minutes", current?.bufferMinutes ?? 0);
  if (!whole(buffer, 0, 240)) return { ok: false, error: "buffer_minutes is the time after a booking before it's free again: 0 to 240" };
  const maxParty = pick("max_party", current?.maxGuests ?? (kind === "service" ? 1 : undefined));
  if (!whole(maxParty, 1, 50)) return { ok: false, error: kind === "table" ? "max_party is the largest party taken: 1 to 50" : "max_party is 1 to 50" };
  const minParty = pick("min_party", current?.minParty ?? 1);
  if (!whole(minParty, 1, maxParty)) return { ok: false, error: `min_party is 1 to ${maxParty}` };
  const bookingMode = pick("booking_mode", current?.bookingMode ?? "instant");
  if (!bookingModes.includes(bookingMode as BookingMode)) return { ok: false, error: `booking_mode is one of ${bookingModes.join(", ")}` };
  const status = pick("status", current?.status ?? "active");
  if (status !== "active" && status !== "hidden") return { ok: false, error: "status is active or hidden" };
  const sortOrder = pick("sort_order", current?.sortOrder ?? 0);
  if (!whole(sortOrder, -1000, 1000)) return { ok: false, error: "sort_order is a whole number" };
  const pricing = validateSlotPricing(pick("pricing", current?.pricing));
  if (!pricing.ok) return { ok: false, error: pricing.error };
  return {
    ok: true,
    value: {
      kind, name, description, units: 1, maxGuests: maxParty, bookingMode: bookingMode as BookingMode, pricing: pricing.rules, status, sortOrder,
      durationMinutes: duration, bufferMinutes: buffer, minParty,
    },
  };
}

export function valuesOf(offering: Offering): OfferingValues {
  return {
    kind: offering.kind,
    name: offering.name,
    description: offering.description,
    units: offering.units,
    maxGuests: offering.maxGuests,
    bookingMode: offering.bookingMode,
    pricing: offering.pricing as PricingRules,
    status: offering.status,
    sortOrder: offering.sortOrder,
    durationMinutes: offering.durationMinutes,
    bufferMinutes: offering.bufferMinutes,
    minParty: offering.minParty,
  };
}

/** Which resources can take each offering (an offering with none listed takes any that fits). */
export async function offeringLinks(businessId: string): Promise<Array<{ offeringId: string; resourceId: string }>> {
  return inBusiness((db) => db.select({ offeringId: offeringResources.offeringId, resourceId: offeringResources.resourceId })
    .from(offeringResources).where(eq(offeringResources.businessId, businessId)), businessId);
}

export async function setOfferingResources(businessId: string, offeringId: string, resourceIds: string[]): Promise<void> {
  await inBusiness(async (db) => {
    await db.delete(offeringResources).where(and(eq(offeringResources.businessId, businessId), eq(offeringResources.offeringId, offeringId)));
    if (resourceIds.length) await db.insert(offeringResources).values(resourceIds.map((resourceId) => ({ businessId, offeringId, resourceId })));
  }, businessId);
}

export async function listOfferings(businessId: string, options: { activeOnly?: boolean } = {}): Promise<Offering[]> {
  return inBusiness((db) => db
    .select()
    .from(offerings)
    .where(options.activeOnly
      ? and(eq(offerings.businessId, businessId), eq(offerings.status, "active"))
      : eq(offerings.businessId, businessId))
    .orderBy(asc(offerings.sortOrder), asc(offerings.name)), businessId);
}

export async function getOffering(businessId: string, id: string): Promise<Offering | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const [row] = await inBusiness((db) => db.select().from(offerings).where(and(eq(offerings.businessId, businessId), eq(offerings.id, id))).limit(1), businessId);
  return row;
}

const isNameTaken = (error: unknown) => {
  const database = ((error as { cause?: unknown }).cause ?? error) as { code?: string; constraint?: string };
  return database.code === "23505" && database.constraint === "offerings_name_idx";
};

export async function createOffering(businessId: string, value: OfferingValues, userId: string | null): Promise<Offering | "name_taken"> {
  try {
    const [row] = await inBusiness((db) => db.insert(offerings).values({ businessId, ...value, updatedBy: userId }).returning(), businessId);
    return row;
  } catch (error) {
    if (isNameTaken(error)) return "name_taken";
    throw error;
  }
}

export async function updateOffering(businessId: string, id: string, value: OfferingValues, userId: string | null): Promise<Offering | "name_taken" | undefined> {
  try {
    const [row] = await inBusiness((db) => db
      .update(offerings)
      .set({ ...value, updatedBy: userId, updatedAt: new Date() })
      .where(and(eq(offerings.businessId, businessId), eq(offerings.id, id)))
      .returning(), businessId);
    return row;
  } catch (error) {
    if (isNameTaken(error)) return "name_taken";
    throw error;
  }
}

/** Deletes a room type nobody has booked; hides one with bookings. */
export async function removeOffering(businessId: string, id: string): Promise<"deleted" | "hidden" | "not_found"> {
  return inBusiness(async (db) => {
    const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(bookings).where(and(eq(bookings.businessId, businessId), eq(bookings.offeringId, id)));
    if ((used?.n ?? 0) > 0) {
      const hidden = await db.update(offerings).set({ status: "hidden", updatedAt: new Date() })
        .where(and(eq(offerings.businessId, businessId), eq(offerings.id, id))).returning({ id: offerings.id });
      return hidden.length ? "hidden" : "not_found";
    }
    const deleted = await db.delete(offerings).where(and(eq(offerings.businessId, businessId), eq(offerings.id, id))).returning({ id: offerings.id });
    return deleted.length ? "deleted" : "not_found";
  }, businessId);
}

/** What a service or table booking costs, in words: "KSh 1,500", "KSh 2,000 a person", "free". */
export function slotPriceText(pricing: SlotPricing, currency: BookingCurrency): string {
  const parts = [
    ...(pricing.price ? [formatMoney(pricing.price, currency)] : []),
    ...(pricing.per_person ? [`${formatMoney(pricing.per_person, currency)} a person`] : []),
  ];
  return parts.join(" + ") || "free";
}

/** An offering as the staff API shows it. */
export function publicOffering(offering: Offering, currency: BookingCurrency, resourceIds: string[] = []) {
  if (isSlotKind(offering.kind)) {
    const pricing = offering.pricing as SlotPricing;
    return {
      id: offering.id,
      kind: offering.kind,
      name: offering.name,
      description: offering.description,
      duration_minutes: offering.durationMinutes,
      buffer_minutes: offering.bufferMinutes,
      min_party: offering.minParty,
      max_party: offering.maxGuests,
      booking_mode: offering.bookingMode,
      pricing,
      price_display: slotPriceText(pricing, currency),
      resource_ids: resourceIds,
      status: offering.status,
      sort_order: offering.sortOrder,
      updated_at: offering.updatedAt,
    };
  }
  const pricing = offering.pricing as PricingRules;
  return {
    id: offering.id,
    kind: offering.kind,
    name: offering.name,
    description: offering.description,
    units: offering.units,
    max_guests: offering.maxGuests,
    booking_mode: offering.bookingMode,
    pricing,
    status: offering.status,
    sort_order: offering.sortOrder,
    from_nightly_display: formatMoney(fromNightly(pricing), currency),
    updated_at: offering.updatedAt,
  };
}

// ── A spreadsheet of room types ───────────────────────────────────────
// One row per room type, amounts in shillings (or dollars):
//   name, units, max_guests, nightly, weekend_nightly, included_guests,
//   extra_guest_nightly, min_nights, booking_mode, description
// Only name, units, max_guests and nightly are required. A row whose name
// matches an existing room type updates it.
//
// People paste what they have, so it reads all of these: a CSV file, cells
// copied from Excel or Google Sheets (tabs between them), a CSV saved with
// semicolons, the mark Excel puts at the start of a saved file, quotes a
// phone or a document turned curly, headings in plain words ("Room type",
// "Rooms", "Sleeps", "Price per night"), amounts like "KSh 5,000" and
// "on request". Columns it doesn't know are left out and named.

/** The rows of a CSV text (quotes and commas inside quotes are understood), split on commas, tabs or semicolons. */
export function parseCsv(text: string): string[][] {
  let source = text.replace(/^\uFEFF/, "");
  // Curly quotes only when there are no straight ones: a document or a phone changed them all.
  if (!source.includes('"') && /[\u201C\u201D]/.test(source)) source = source.replace(/[\u201C\u201D]/g, '"');
  const delimiter = delimiterOf(source);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows.map((cells) => cells.map((cell) => cell.trim()));
}

/** What separates the cells: a tab (cells copied from a spreadsheet), else a semicolon or a comma, whichever the header row has more of. */
function delimiterOf(text: string): string {
  const header = text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  const outside = header.replace(/"[^"]*"/g, "");
  if (outside.includes("\t")) return "\t";
  const count = (char: string) => outside.split(char).length - 1;
  return count(";") > count(",") ? ";" : ",";
}

export type CsvRoom = { line: number; input: Record<string, unknown> };

const COLUMNS = ["name", "units", "max_guests", "nightly", "weekend_nightly", "included_guests", "extra_guest_nightly", "min_nights", "booking_mode", "description"] as const;
type Column = (typeof COLUMNS)[number];

/** Headings in plain words, as people write them, for each column. */
const HEADINGS: Record<Column, string[]> = {
  name: ["name", "room", "rooms_name", "room_name", "room_type", "type", "type_of_room"],
  units: ["units", "rooms", "number_of_rooms", "no_of_rooms", "how_many", "how_many_rooms", "how_many_rooms_of_this_type", "count", "quantity", "qty"],
  max_guests: ["max_guests", "sleeps", "guests", "max_guests_per_room", "guests_one_room_sleeps", "capacity", "occupancy", "max_occupancy", "people", "pax"],
  nightly: ["nightly", "price", "rate", "price_per_night", "price_a_night", "per_night", "a_night", "nightly_price", "nightly_rate", "rate_per_night", "room_rate", "amount"],
  weekend_nightly: ["weekend_nightly", "weekend", "weekend_price", "weekend_rate", "weekend_price_per_night"],
  included_guests: ["included_guests", "guests_included", "guests_the_price_includes"],
  extra_guest_nightly: ["extra_guest_nightly", "extra_guest", "extra_guest_price", "extra_person", "extra_person_price", "extra_guest_per_night"],
  min_nights: ["min_nights", "minimum_nights", "min_stay", "minimum_stay"],
  booking_mode: ["booking_mode", "booking", "booked", "mode", "how_it_s_booked", "how_booked"],
  description: ["description", "details", "about", "notes", "what_s_included"],
};

/** "Price per night (KSh)" → "price_per_night", "KSh a night" → "a_night". */
function headingKey(heading: string): string {
  return heading.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/(^|_)(ksh|kes|usd|shillings?|dollars?)(?=_|$)/g, "").replace(/_+/g, "_").replace(/^_|_$/g, "");
}

function columnOf(heading: string): Column | null {
  const key = headingKey(heading);
  return COLUMNS.find((column) => HEADINGS[column].includes(key)) ?? null;
}

/** "on request" → request, "book now" → instant, "ask" → enquiry; anything else as written, for the checks to name. */
function bookingModeOf(text: string): string {
  const value = text.trim().toLowerCase();
  if (/^(instant|instantly|book now|booked now|direct|online)$/.test(value)) return "instant";
  if (/^(request|on request|by request|requests?)$/.test(value)) return "request";
  if (/^(enquiry|inquiry|enquire|enquiries|ask|ask us)$/.test(value)) return "enquiry";
  return value;
}

/** "3", "3 rooms", "sleeps 4" → the whole number in it; null when there's none or more than one. */
function wholeIn(text: string): number | null {
  const found = text.match(/\d+(?:[.,]\d+)?/g);
  if (!found || found.length !== 1 || /[.,]/.test(found[0])) return null;
  return Number(found[0]);
}

/** Room types from a spreadsheet, as inputs for validateOffering, or the first problem. */
export function roomsFromCsv(text: string): { ok: true; rooms: CsvRoom[]; ignored: string[] } | { ok: false; error: string } {
  const rows = parseCsv(text);
  if (rows.length < 2) return { ok: false, error: "The spreadsheet needs a header row and at least one room type." };
  if (rows.length > 101) return { ok: false, error: "Up to 100 room types at a time." };
  const columns = rows[0].map(columnOf);
  const ignored = rows[0].filter((heading, index) => columns[index] === null && heading !== "");
  const named: Record<Column, string> = { name: "Room type", units: "Rooms", max_guests: "Sleeps", nightly: "Price per night", weekend_nightly: "", included_guests: "", extra_guest_nightly: "", min_nights: "", booking_mode: "", description: "" };
  for (const required of ["name", "units", "max_guests", "nightly"] as const) {
    if (!columns.includes(required)) {
      return { ok: false, error: `The header row needs a "${required}" column (or "${named[required]}"). It has: ${rows[0].join(", ") || "nothing"}.` };
    }
  }
  const twice = COLUMNS.find((column) => columns.filter((found) => found === column).length > 1);
  if (twice) return { ok: false, error: `Two columns mean "${twice}": keep one.` };

  const rooms: CsvRoom[] = [];
  for (const [index, cells] of rows.slice(1).entries()) {
    const line = index + 2;
    const cell = (column: Column) => cells[columns.indexOf(column)] ?? "";
    const number = (column: Column) => {
      if (cell(column) === "") return undefined;
      const value = wholeIn(cell(column));
      if (value === null) throw new Error(`Line ${line}: ${column} "${cell(column)}" isn't a whole number.`);
      return value;
    };
    const money = (column: Column) => {
      if (cell(column) === "") return undefined;
      const minor = toMinor(cell(column).replace(/^(ksh|kes|usd|sh)\.?\s*|\$/i, "").replace(/\s*(\/|per|a)\s*night$/i, "").replace(/\s+/g, ""));
      if (minor === null) throw new Error(`Line ${line}: ${column} "${cell(column)}" isn't an amount.`);
      return minor;
    };
    try {
      const pricing: Record<string, unknown> = { nightly: money("nightly") };
      for (const column of ["weekend_nightly", "extra_guest_nightly"] as const) {
        const value = money(column);
        if (value !== undefined) pricing[column] = value;
      }
      for (const column of ["included_guests", "min_nights"] as const) {
        const value = number(column);
        if (value !== undefined) pricing[column] = value;
      }
      rooms.push({
        line,
        input: {
          name: cell("name"),
          units: number("units"),
          max_guests: number("max_guests"),
          ...(cell("booking_mode") ? { booking_mode: bookingModeOf(cell("booking_mode")) } : {}),
          ...(cell("description") ? { description: cell("description") } : {}),
          pricing,
        },
      });
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }
  return { ok: true, rooms, ignored };
}
