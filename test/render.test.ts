import { test } from "node:test";
import assert from "node:assert/strict";
import { ClawnifyServicesError, type StagedFile, type VideoAsset } from "@clawnify/services";
import { MAX_ASSETS, MAX_INLINE_BYTES, startRender, stagedSrc, usesAsset, type RenderAsset, type RenderIO } from "../src/server/render.ts";

const NOW = Date.parse("2026-10-08T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function asset(over: Partial<RenderAsset> = {}): RenderAsset {
  return {
    id: "a1",
    key: "demo.mp4",
    content_type: "video/mp4",
    size: 36_000_000,
    service_key: null,
    service_key_expires_at: null,
    ...over,
  };
}

/** `refuse`: what the service answers to the first start calls, in order: an error code, or [code, the path it names]. */
function world(refuse: (string | [string, string])[] = []) {
  const calls: string[] = [];
  const started: VideoAsset[][] = [];
  let n = 0;
  const io: RenderIO = {
    async stage(a) {
      calls.push(`stage ${a.key}`);
      n += 1;
      const key = `stage/tok/${n}.mp4`;
      return { src: `file:${key}`, key, size: a.size, content_type: a.content_type, expires_at: new Date(NOW + 30 * DAY).toISOString() } satisfies StagedFile;
    },
    async remember(id, staged) {
      calls.push(`remember ${id} ${staged?.key ?? null}`);
    },
    async bytes(key) {
      calls.push(`bytes ${key}`);
      return new TextEncoder().encode("<svg/>").buffer as ArrayBuffer;
    },
    async start(opts) {
      started.push(opts.assets);
      const next = refuse.shift();
      if (next) {
        const [code, path] = typeof next === "string" ? [next, undefined] : next;
        throw new ClawnifyServicesError(code, { status: 422, code, body: path ? { path } : {} });
      }
      return "job-1";
    },
  };
  return { io, calls, started };
}

const html = (...keys: string[]) => `<div id="root">${keys.map((k) => `<video src="assets/${k}"></video>`).join("")}</div>`;
const args = (assets: RenderAsset[], keys: string[]) => ({
  html: html(...keys),
  fps: 30,
  assets,
  filename: "x.mp4",
  format: "mp4" as const,
});

test("a big clip is staged, never read into memory, and its pointer kept", async () => {
  const w = world();
  const id = await startRender(w.io, args([asset()], ["demo.mp4"]), NOW);
  assert.equal(id, "job-1");
  assert.deepEqual(w.calls, ["stage demo.mp4", "remember a1 stage/tok/1.mp4"]);
  assert.deepEqual(w.started[0], [{ path: "demo.mp4", src: "file:stage/tok/1.mp4" }]);
});

test("a kept copy with days left is reused; one about to expire is staged again", async () => {
  const fresh = asset({ service_key: "stage/tok/old.mp4", service_key_expires_at: new Date(NOW + 10 * DAY).toISOString() });
  const w = world();
  await startRender(w.io, args([fresh], ["demo.mp4"]), NOW);
  assert.deepEqual(w.calls, []);
  assert.deepEqual(w.started[0], [{ path: "demo.mp4", src: "file:stage/tok/old.mp4" }]);

  const ending = { ...fresh, service_key_expires_at: new Date(NOW + 2 * 60 * 60 * 1000).toISOString() };
  assert.equal(stagedSrc(ending, NOW), null);
  const w2 = world();
  await startRender(w2.io, args([ending], ["demo.mp4"]), NOW);
  assert.deepEqual(w2.calls, ["stage demo.mp4", "remember a1 stage/tok/1.mp4"]);
});

test("only the files the HTML uses go; what cannot be staged goes inline", async () => {
  const w = world();
  const svg = asset({ id: "a2", key: "logo.svg", content_type: "image/svg+xml", size: 6 });
  const unused = asset({ id: "a3", key: "other.mp4" });
  await startRender(w.io, args([asset(), svg, unused], ["demo.mp4", "logo.svg"]), NOW);
  assert.deepEqual(w.started[0], [
    { path: "demo.mp4", src: "file:stage/tok/1.mp4" },
    { path: "logo.svg", dataBase64: btoa("<svg/>") },
  ]);
  assert.ok(!w.calls.some((c) => c.includes("other.mp4")));
});

test("a kept copy the service no longer has is staged again, once", async () => {
  const kept = asset({ service_key: "stage/oldtoken/x.mp4", service_key_expires_at: new Date(NOW + 10 * DAY).toISOString() });
  const w = world(["forbidden_source"]);
  assert.equal(await startRender(w.io, args([kept], ["demo.mp4"]), NOW), "job-1");
  assert.deepEqual(w.started.map((a) => a[0].src), ["file:stage/oldtoken/x.mp4", "file:stage/tok/1.mp4"]);

  const w2 = world(["staged_file_missing", "staged_file_missing"]);
  await assert.rejects(startRender(w2.io, args([kept], ["demo.mp4"]), NOW), { code: "staged_file_missing" });
  assert.equal(w2.started.length, 2);
});

test("other refusals are not retried", async () => {
  const w = world(["quota_exceeded"]);
  await assert.rejects(startRender(w.io, args([asset()], ["demo.mp4"]), NOW), { code: "quota_exceeded" });
  assert.equal(w.started.length, 1);
});

test("too much that cannot be staged fails before anything is read", async () => {
  const w = world();
  const fonts = [1, 2].map((i) => asset({ id: `f${i}`, key: `font${i}.woff2`, content_type: "font/woff2", size: MAX_INLINE_BYTES / 2 + 1 }));
  await assert.rejects(startRender(w.io, args(fonts, ["font1.woff2", "font2.woff2"]), NOW), /over 20 MB together/);
  assert.deepEqual(w.calls, []);
  assert.deepEqual(w.started, []);
});

test("an upload gone from storage fails the export by name, and its pointer is cleared", async () => {
  const w = world();
  w.io.stage = async () => null;
  const gone = { message: "Missing source file: demo.mp4. Upload it again and update the composition." };
  await assert.rejects(startRender({ ...w.io, remember: async (id, staged) => { w.calls.push(`remember ${id} ${staged?.key ?? null}`); } }, args([asset()], ["demo.mp4"]), NOW), gone);
  assert.deepEqual(w.calls, ["remember a1 null"]);
  assert.deepEqual(w.started, []);

  // The same for a file that goes inline.
  const inline = world();
  inline.io.bytes = async () => null;
  const svg = asset({ id: "a2", key: "logo.svg", content_type: "image/svg+xml", size: 6 });
  await assert.rejects(startRender(inline.io, args([svg], ["logo.svg"]), NOW), { message: "Missing source file: logo.svg. Upload it again and update the composition." });
  assert.deepEqual(inline.started, []);
});

test("an asset is used when the HTML names it whole", () => {
  assert.equal(usesAsset('<video src="assets/a.mp4">', "a.mp4"), true);
  assert.equal(usesAsset("background:url(assets/a.mp4)", "a.mp4"), true);
  assert.equal(usesAsset('<video src="assets/a.mp4?v=2">', "a.mp4"), true);
  assert.equal(usesAsset("assets/a.mp4", "a.mp4"), true);
  // A longer name that starts with the key is another file.
  assert.equal(usesAsset('<video src="assets/a.mp4.bak">', "a.mp4"), false);
  assert.equal(usesAsset('<video src="assets/renders/1.mp4">', "renders/1"), false);
  assert.equal(usesAsset('<video src="assets/ab.mp4">', "a"), false);
  // One use among others is enough.
  assert.equal(usesAsset('<i src="assets/a.mp4.bak"><b src="assets/a.mp4">', "a.mp4"), true);
  // A key with something unusual in it is matched as written.
  assert.equal(usesAsset('<video src="assets/my clip.mp4">', "my clip.mp4"), true);
  // A full stop after the name ends a sentence, not the file name.
  assert.equal(usesAsset("<!-- uses assets/a.mp4. -->", "a.mp4"), true);
  assert.equal(usesAsset("<!-- uses assets/a.mp4.. -->", "a.mp4"), true);
});

test("20 files fit; one more fails before anything is staged or read", async () => {
  const keys = Array.from({ length: MAX_ASSETS }, (_, i) => `renders/${i}.mp4`);
  // `renders/1` and a spare svg are in the library but the HTML names neither whole.
  const assets = [...keys, "renders/1", "extra.svg"].map((key) => asset({ key, id: key }));
  const w = world();
  await startRender(w.io, args(assets, [...keys, `${keys[0]}?v=1`]), NOW);
  assert.deepEqual(w.started[0].map((a) => a.path), keys);

  const over = world();
  await assert.rejects(startRender(over.io, args(assets, [...keys, "extra.svg"]), NOW), { message: "This composition references 21 files. An export supports up to 20." });
  assert.deepEqual(over.calls, []);
  assert.deepEqual(over.started, []);
});

const kept = (key: string, token = "tok") => asset({ key, id: key, service_key: `stage/${token}/${key}`, service_key_expires_at: new Date(NOW + 7 * DAY).toISOString() });

test("one expired copy is staged again alone; the rest of the manifest is reused", async () => {
  const w = world([["staged_file_missing", "second.mp4"]]);
  await startRender(w.io, args([kept("first.mp4"), kept("second.mp4"), asset({ key: "cold.mp4", id: "cold" })], ["first.mp4", "second.mp4", "cold.mp4"]), NOW);
  // The cold clip is staged on the way in; only the named one again after the refusal.
  assert.deepEqual(w.calls.filter((c) => c.startsWith("stage ")), ["stage cold.mp4", "stage second.mp4"]);
  assert.deepEqual(w.started[1], [w.started[0][0], { path: "second.mp4", src: "file:stage/tok/2.mp4" }, w.started[0][2]]);
});

test("two expired copies are both staged again, one refusal each", async () => {
  const w = world([["staged_file_missing", "a.mp4"], ["staged_file_missing", "c.mp4"]]);
  await startRender(w.io, args([kept("a.mp4"), kept("b.mp4"), kept("c.mp4")], ["a.mp4", "b.mp4", "c.mp4"]), NOW);
  assert.deepEqual(w.calls.filter((c) => c.startsWith("stage ")), ["stage a.mp4", "stage c.mp4"]);
  assert.equal(w.started.length, 3);
  assert.deepEqual(w.started[2].map((a) => (a as { src: string }).src), ["file:stage/tok/1.mp4", "file:stage/tok/b.mp4", "file:stage/tok/2.mp4"]);
});

test("a name the service gives that is not in the manifest refreshes every kept copy, never a failure", async () => {
  const w = world([["staged_file_missing", "stage/tok/a.mp4"]]);
  await startRender(w.io, args([kept("a.mp4"), kept("b.mp4")], ["a.mp4", "b.mp4"]), NOW);
  assert.deepEqual(w.calls.filter((c) => c.startsWith("stage ")), ["stage a.mp4", "stage b.mp4"]);
  assert.equal(w.started.length, 2);
});

test("a changed token refreshes every kept copy, and a copy just uploaded is not retried", async () => {
  const w = world([["forbidden_source", "a.mp4"]]);
  await startRender(w.io, args([kept("a.mp4", "old"), kept("b.mp4", "old"), asset({ key: "c.mp4", id: "c" })], ["a.mp4", "b.mp4", "c.mp4"]), NOW);
  // c.mp4 was staged on the way in (stage 1) and is not staged again.
  assert.deepEqual(w.calls.filter((c) => c.startsWith("stage ")), ["stage c.mp4", "stage a.mp4", "stage b.mp4"]);

  // A refusal that names a copy this export just uploaded is not a stale pointer.
  const fresh = world([["staged_file_missing", "c.mp4"]]);
  await assert.rejects(
    startRender(fresh.io, args([kept("a.mp4"), asset({ key: "c.mp4", id: "c" })], ["a.mp4", "c.mp4"]), NOW),
    { code: "staged_file_missing" },
  );
  assert.equal(fresh.started.length, 1);

  // And with nothing kept there is nothing to be stale.
  const none = world([["staged_file_missing", "a.mp4"]]);
  await assert.rejects(startRender(none.io, args([asset()], ["demo.mp4"]), NOW), { code: "staged_file_missing" });
  assert.equal(none.started.length, 1);
});
