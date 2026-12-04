// The picture cache (src/db/picture-cache.ts): bytes come from the database once per fingerprint.
import assert from "node:assert/strict";
import test from "node:test";
import { cachedPicture, keepPicture, readPicture } from "../../src/db/picture-cache.ts";

test("a picture's bytes are read from the database once; a changed picture (new fingerprint) is read afresh", async () => {
  let reads = 0;
  const read = (sha256: string, body: string) => readPicture(async () => ({ sha256, contentType: "image/png" }), async () => { reads++; return Buffer.from(body); });
  assert.equal((await read("a".repeat(64), "one"))!.bytes.toString(), "one");
  assert.equal((await read("a".repeat(64), "ignored"))!.bytes.toString(), "one");
  assert.equal(reads, 1);
  assert.equal((await read("b".repeat(64), "two"))!.bytes.toString(), "two");
  assert.equal(reads, 2);
  assert.equal(await readPicture(async () => undefined, async () => Buffer.from("x")), null, "no such picture");
});

test("the cache keeps at most 64 MB, dropping the least recently used first", () => {
  const big = (n: number) => Buffer.alloc(3 * 1024 * 1024, n);
  for (let i = 0; i < 22; i++) keepPicture(`big-${i}`, big(i));
  assert.equal(cachedPicture("big-0"), undefined, "the oldest went");
  assert.ok(cachedPicture("big-21"));
  keepPicture("huge", Buffer.alloc(5 * 1024 * 1024));
  assert.equal(cachedPicture("huge"), undefined, "one picture never fills it");
});
