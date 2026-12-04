// src/db/picture-cache.ts
//
// Pictures kept in the database (item photos, section banners, logos) are
// read from it once and then served from here, by their fingerprint
// (sha256): every new customer who opens a menu no longer pulls each photo
// out of the database again, which is what the database's data allowance
// pays for. A changed picture has a new fingerprint, so nothing stale is
// ever served. The least recently used go first past 64 MB.

const MAX_BYTES = 64 * 1024 * 1024;
const kept = new Map<string, Buffer>();
let total = 0;

/** The picture with this fingerprint, if it's been read since the service started. */
export function cachedPicture(sha256: string): Buffer | undefined {
  const bytes = kept.get(sha256);
  if (bytes) {
    kept.delete(sha256);
    kept.set(sha256, bytes);
  }
  return bytes;
}

export function keepPicture(sha256: string, bytes: Buffer): void {
  if (kept.has(sha256) || bytes.length > MAX_BYTES / 16) return;
  kept.set(sha256, bytes);
  total += bytes.length;
  for (const [key, value] of kept) {
    if (total <= MAX_BYTES) break;
    kept.delete(key);
    total -= value.length;
  }
}

/**
 * Reads a picture's type and fingerprint (a few bytes), then its bytes only
 * when they aren't kept here already. `meta` and `bytes` run in the caller's
 * transaction, against the same row.
 */
export async function readPicture<M extends { sha256: string }>(meta: () => Promise<M | undefined>, bytes: () => Promise<Buffer | undefined>): Promise<(M & { bytes: Buffer }) | null> {
  const found = await meta();
  if (!found) return null;
  const hit = cachedPicture(found.sha256);
  if (hit) return { ...found, bytes: hit };
  const read = await bytes();
  if (!read) return null;
  keepPicture(found.sha256, read);
  return { ...found, bytes: read };
}
