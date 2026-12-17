import { test } from "node:test";
import assert from "node:assert/strict";
import { makeKey } from "../src/server/uploads.ts";
import {
  MAX_PARTS,
  PART_BYTES,
  formatBytes,
  inferMediaType,
  isSafeUploadKey,
  planParts,
} from "../src/shared/upload-plan.ts";

test("planParts splits a file into 1-indexed ranges covering every byte", () => {
  assert.deepEqual(planParts(0), []);
  assert.deepEqual(planParts(128.6 * 1e6, 25 * 1024 * 1024), [
    { partNumber: 1, start: 0, end: 26214400 },
    { partNumber: 2, start: 26214400, end: 52428800 },
    { partNumber: 3, start: 52428800, end: 78643200 },
    { partNumber: 4, start: 78643200, end: 104857600 },
    { partNumber: 5, start: 104857600, end: 128600000 },
  ]);
  assert.deepEqual(planParts(10, 10), [{ partNumber: 1, start: 0, end: 10 }]);
});

test("planParts rejects files that exceed R2's 10,000-part limit", () => {
  assert.throws(() => planParts((MAX_PARTS + 1) * PART_BYTES), /maximum/i);
});

test("isSafeUploadKey permits flat asset keys and rejects traversal or subdirectories", () => {
  assert.equal(isSafeUploadKey("img-5903-3fa9c2d1.mov"), true);
  assert.equal(isSafeUploadKey("renders/clip.mp4"), false);
  assert.equal(isSafeUploadKey("../secret.txt"), false);
  assert.equal(isSafeUploadKey("a..b.mov"), false);
  assert.equal(isSafeUploadKey(""), false);
});

test("makeKey sanitizes dot-prefixed and double-dot names so keys stay safe", () => {
  for (const name of [".hidden.mov", "my..file.mov", "...", "My Clip (1).MOV"]) {
    const clean = makeKey(name);
    assert.equal(isSafeUploadKey(clean), true, `expected safe key for ${name}, got ${clean}`);
  }
});

test("inferMediaType fills in video/quicktime when browsers omit type or report octet-stream on .MOV", () => {
  assert.equal(inferMediaType("IMG_5903.MOV", ""), "video/quicktime");
  assert.equal(inferMediaType("IMG_5903.MOV", "application/octet-stream"), "video/quicktime");
  assert.equal(inferMediaType("clip.mp4", "video/mp4; codecs=avc1"), "video/mp4");
  assert.equal(inferMediaType("unknown.bin", ""), "application/octet-stream");
});

test("formatBytes formats KB, MB, and GB cleanly", () => {
  assert.equal(formatBytes(0), "");
  assert.equal(formatBytes(512), "1 KB");
  assert.equal(formatBytes(128_600_000), "128.6 MB");
  assert.equal(formatBytes(1_500_000_000), "1.5 GB");
});
