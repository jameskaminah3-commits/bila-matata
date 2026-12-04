// src/prices/library.ts
//
// Earlier pictures (migration 0051): photos of items that were removed, or
// that were changed or taken off, kept under the item's name inside the
// business. The team can choose one for an item, or put them back on every
// item with the same name that has no photo (after the list was replaced,
// say). Only the business's own staff see them; nothing here is public. A
// photo that's used again leaves the library, so it's never stored twice.

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { BrandImageType } from "../brand/assets.ts";
import { inBusiness } from "../db/tenant.ts";

/** What the library may hold per business, kept photos and ones waiting to be matched together (migration 0051). */
export const LIBRARY_MAX_BYTES = 40 * 1024 * 1024;

export type KeptPicture = { id: string; name: string; section: string | null; keptAt: string; inUse: boolean };

/** "Mojito (Jug)" and "mojito  (jug)" are the same item; accents and punctuation don't count. */
export function pictureKey(name: string): string {
  return name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** The name without a size or kind in brackets at its end: "Mojito (Jug)" → "mojito". */
export function pictureBase(name: string): string {
  return pictureKey(name.replace(/\s*\([^()]*\)\s*$/, "")) || pictureKey(name);
}

type Need = { id: string; name: string; section: string | null };
type Kept = { id: string; name: string; section: string | null };

/**
 * Which kept picture goes on which item: the same name first, else the same
 * name without its size ("Mojito (Glass)" for "Mojito (Jug)"); the same
 * section, then the newest, when there's more than one. `kept` is newest first.
 */
export function matchPictures(needs: Need[], kept: Kept[]): Array<{ itemId: string; pictureId: string }> {
  const sameSection = (a: string | null, b: string | null) => pictureKey(a ?? "") === pictureKey(b ?? "");
  const best = (candidates: Kept[], section: string | null) => candidates.find((k) => sameSection(k.section, section)) ?? candidates[0];
  const byKey = new Map<string, Kept[]>();
  const byBase = new Map<string, Kept[]>();
  for (const k of kept) {
    const key = pictureKey(k.name);
    const base = pictureBase(k.name);
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), k]);
    byBase.set(base, [...(byBase.get(base) ?? []), k]);
  }
  const out: Array<{ itemId: string; pictureId: string }> = [];
  for (const need of needs) {
    const exact = byKey.get(pictureKey(need.name));
    const loose = byBase.get(pictureBase(need.name));
    const pick = exact?.length ? best(exact, need.section) : loose?.length ? best(loose, need.section) : undefined;
    if (pick) out.push({ itemId: need.id, pictureId: pick.id });
  }
  return out;
}

/** "Beef_Skewers.JPG" → "Beef Skewers": the item a photo's file name says it shows. */
export function nameFromFile(file: string): string {
  return file.replace(/^.*[\\/]/, "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

async function needsOf(client: PoolClient, businessId: string): Promise<Need[]> {
  const { rows } = await client.query<Need>(
    "select id, name, section from price_items where business_id = $1 and source = 'manual' and image_version is null and image_url is null order by sort_order, name",
    [businessId],
  );
  return rows;
}

async function needsAndKept(client: PoolClient, businessId: string): Promise<{ needs: Need[]; kept: Kept[] }> {
  const needs = await needsOf(client, businessId);
  const { rows: kept } = await client.query<Kept>(
    "select id, item_name as name, item_section as section from catalogue_image_library where business_id = $1 order by kept_at desc",
    [businessId],
  );
  return { needs, kept };
}

/** Puts a kept picture on an item (in the caller's transaction). False when either isn't there. */
async function usePicture(client: PoolClient, businessId: string, itemId: string, pictureId: string, userId: string | null): Promise<boolean> {
  const { rowCount } = await client.query(
    `insert into catalogue_images (business_id, item_id, content_type, bytes, sha256, updated_by)
     select l.business_id, p.id, l.content_type, l.bytes, l.sha256, $4
       from catalogue_image_library l join price_items p on p.business_id = l.business_id and p.id = $2
      where l.business_id = $1 and l.id = $3
     on conflict (business_id, item_id) do update set content_type = excluded.content_type, bytes = excluded.bytes, sha256 = excluded.sha256, updated_by = excluded.updated_by, updated_at = now()`,
    [businessId, itemId, pictureId, userId],
  );
  if (!rowCount) return false;
  await client.query(
    "update price_items p set image_version = left(c.sha256, 12), updated_at = now() from catalogue_images c where p.business_id = $1 and p.id = $2 and c.business_id = p.business_id and c.item_id = p.id",
    [businessId, itemId],
  );
  return true;
}

/** Every kept picture, newest first, and how many items without a photo one would go on by name. */
export async function listKeptPictures(businessId: string): Promise<{ pictures: KeptPicture[]; fits: number }> {
  return inBusiness(async (_db, client) => {
    const { rows } = await client.query<{ id: string; name: string; section: string | null; kept_at: Date; in_use: boolean }>(
      `select l.id, l.item_name as name, l.item_section as section, l.kept_at,
              exists (select 1 from catalogue_images c where c.business_id = l.business_id and c.sha256 = l.sha256) as in_use
         from catalogue_image_library l where l.business_id = $1 order by l.kept_at desc`,
      [businessId],
    );
    const { needs, kept } = await needsAndKept(client, businessId);
    return {
      pictures: rows.map((r) => ({ id: r.id, name: r.name, section: r.section, keptAt: r.kept_at.toISOString(), inUse: r.in_use })),
      fits: matchPictures(needs, kept).length,
    };
  }, businessId);
}

export async function readKeptPicture(businessId: string, pictureId: string): Promise<{ contentType: string; bytes: Buffer } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(pictureId)) return null;
  return inBusiness(async (_db, client) => {
    const { rows } = await client.query<{ content_type: string; bytes: Buffer }>("select content_type, bytes from catalogue_image_library where business_id = $1 and id = $2", [businessId, pictureId]);
    return rows[0] ? { contentType: rows[0].content_type, bytes: rows[0].bytes } : null;
  }, businessId);
}

/** Used again: the item has it now, so the library needn't keep a second copy. */
async function release(client: PoolClient, businessId: string, pictureIds: string[]): Promise<void> {
  if (pictureIds.length) await client.query("delete from catalogue_image_library where business_id = $1 and id = any($2::uuid[])", [businessId, pictureIds]);
}

/** Puts one kept picture on one item. False when either isn't there. */
export async function useKeptPicture(businessId: string, itemId: string, pictureId: string, userId: string | null): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(itemId) || !/^[0-9a-f-]{36}$/i.test(pictureId)) return false;
  return inBusiness(async (_db, client) => {
    if (!(await usePicture(client, businessId, itemId, pictureId, userId))) return false;
    await release(client, businessId, [pictureId]);
    return true;
  }, businessId);
}

/** Puts kept pictures back on items with the same name that have no photo (in the caller's transaction). */
export async function putPicturesBack(client: PoolClient, businessId: string, userId: string | null): Promise<number> {
  const { needs, kept } = await needsAndKept(client, businessId);
  let restored = 0;
  const used = new Set<string>();
  for (const match of matchPictures(needs, kept)) {
    if (await usePicture(client, businessId, match.itemId, match.pictureId, userId)) { restored++; used.add(match.pictureId); }
  }
  // After every match: one photo may go on more than one size of an item.
  await release(client, businessId, [...used]);
  return restored;
}

export async function restoreKeptPictures(businessId: string, userId: string | null): Promise<number> {
  return inBusiness((_db, client) => putPicturesBack(client, businessId, userId), businessId);
}

/**
 * A photo the team added (many at once, each named after its item): it goes
 * on every item with that name that has no photo; else it waits in the
 * library for the team to match. "full" when the library has no room.
 */
export async function addPicture(businessId: string, fileName: string, image: { contentType: BrandImageType; bytes: Buffer }, userId: string | null): Promise<{ placed: string[]; waiting: { id: string; name: string } | null } | "full"> {
  const name = nameFromFile(fileName) || "Photo";
  const sha256 = createHash("sha256").update(image.bytes).digest("hex");
  return inBusiness(async (_db, client) => {
    const { rows: [{ used }] } = await client.query<{ used: string }>("select coalesce(sum(octet_length(bytes)), 0)::bigint as used from catalogue_image_library where business_id = $1 and sha256 <> $2", [businessId, sha256]);
    if (Number(used) + image.bytes.length > LIBRARY_MAX_BYTES) return "full";
    const { rows: [kept] } = await client.query<{ id: string }>(
      `insert into catalogue_image_library (business_id, item_name, item_section, content_type, bytes, sha256) values ($1, $2, null, $3, $4, $5)
       on conflict (business_id, sha256) do update set item_name = excluded.item_name, kept_at = now() returning id`,
      [businessId, name, image.contentType, image.bytes, sha256],
    );
    const needs = await needsOf(client, businessId);
    const placed: string[] = [];
    for (const match of matchPictures(needs, [{ id: kept.id, name, section: null }])) {
      if (await usePicture(client, businessId, match.itemId, kept.id, userId)) placed.push(needs.find((need) => need.id === match.itemId)!.name);
    }
    if (!placed.length) return { placed, waiting: { id: kept.id, name } };
    await release(client, businessId, [kept.id]);
    return { placed, waiting: null };
  }, businessId);
}
