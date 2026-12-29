// Series through the real API: the app's routes against an in-memory SQLite
// database built from schema.sql, the way @clawnify/db reaches a database
// that is not D1 (its STORAGE binding). No network: a lint that would ask
// Google about a font gets no answer and keeps its own finding.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";

const sqlite = await import("node:sqlite").catch(() => null);
const registerHooks = (nodeModule as { registerHooks?: (hooks: unknown) => void }).registerHooks;
const skip = !sqlite || !registerHooks ? "needs node:sqlite and module.registerHooks (Node 22.15 or later)" : false;

type App = { request: (path: string, init: RequestInit, env: unknown) => Promise<Response> };
let app: App | undefined;
if (!skip) {
  // The server imports its neighbours without an extension, as the bundler
  // allows. Node needs one: a relative import that has none is tried as .ts.
  registerHooks!({
    resolve(specifier: string, context: unknown, next: (s: string, c: unknown) => unknown) {
      try {
        return next(specifier, context);
      } catch (err) {
        if (!/^\.\.?\//.test(specifier) || /\.[cm]?[jt]sx?$/.test(specifier)) throw err;
        return next(`${specifier}.ts`, context);
      }
    },
  });
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  app = (await import("../src/server/index.ts")).default as unknown as App;
}

const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

function harness() {
  const db = new sqlite!.DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const STORAGE = {
    async query(sql: string, params: unknown[] = []) {
      const stmt = db.prepare(sql);
      const args = params as (string | number | null)[];
      if (/^\s*(select|pragma|with)\b/i.test(sql) || /\breturning\b/i.test(sql)) return { rows: stmt.all(...args) };
      const r = stmt.run(...args);
      return { rows: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  };
  const env = { STORAGE, UPLOADS: {} };
  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await app!.request(
      path,
      { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
      env,
    );
    return { status: res.status, body: await res.json() };
  }
  const newSeries = async (b: Record<string, unknown>) => {
    const r = await call("POST", "/api/series", b);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as { id: string; name: string };
  };
  const newVideo = async (b: Record<string, unknown>) => {
    const r = await call("POST", "/api/compositions", { html: "<div></div>", ...b });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as { id: string; name: string; html: string; series_id: string | null; position: number | null };
  };
  return { db, call, newSeries, newVideo };
}

test("a series is made, listed by name with its count, read with its videos, and changed in part", { skip }, async () => {
  const { call, newSeries, newVideo } = harness();
  const made = await call("POST", "/api/series", {
    name: "  Product \n explainers ",
    description: "How the app works",
    url: "https://example.com/product",
    notes: "About 60 s. A 3 s intro, the logo at the end.",
    template: "avatar-demo-split",
    voice_id: "voice-1",
  });
  assert.equal(made.status, 201);
  assert.equal(made.body.name, "Product explainers");
  assert.equal(made.body.template, "avatar-demo-split");
  assert.equal(made.body.video_count, 0);
  assert.deepEqual(made.body.videos, []);
  const id = made.body.id as string;
  assert.match(id, /^[0-9a-f-]{36}$/);

  await newSeries({ name: "alpha tips" });
  await newVideo({ name: "One", series_id: id });

  const list = await call("GET", "/api/series");
  assert.deepEqual(
    list.body.map((s: { name: string; video_count: number }) => [s.name, s.video_count]),
    [["alpha tips", 0], ["Product explainers", 1]],
  );
  assert.equal("notes" in list.body[1], false, "the list is light: notes are on the series itself");

  const one = await call("GET", `/api/series/${id}`);
  assert.equal(one.body.notes, "About 60 s. A 3 s intro, the logo at the end.");
  assert.deepEqual(one.body.videos.map((v: { name: string }) => v.name), ["One"]);
  assert.equal(typeof one.body.videos[0].html, "string", "each video as the composition list shows it");

  const changed = await call("PUT", `/api/series/${id}`, { notes: "About 45 s." });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.notes, "About 45 s.");
  assert.equal(changed.body.name, "Product explainers");
  assert.equal(changed.body.voice_id, "voice-1");
  assert.equal(changed.body.video_count, 1);

  const cleared = await call("PUT", `/api/series/${id}`, { template: null, url: "", voice_id: null });
  assert.equal(cleared.body.template, null);
  assert.equal(cleared.body.url, null);
  assert.equal(cleared.body.voice_id, null);
  assert.equal(cleared.body.notes, "About 45 s.");

  assert.equal((await call("GET", "/api/series/nope")).status, 404);
  assert.equal((await call("PUT", "/api/series/nope", { name: "x" })).status, 404);
});

test("a series refuses what it cannot keep, and says which field", { skip }, async () => {
  const { call, newSeries } = harness();
  const refused = async (b: unknown, field: string) => {
    const r = await call("POST", "/api/series", b);
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.ok(r.body.problems.some((p: string) => p.startsWith(`${field}:`)), JSON.stringify(r.body));
  };
  await refused({ description: "no name" }, "name");
  await refused({ name: "   " }, "name");
  await refused({ name: "x".repeat(121) }, "name");
  await refused({ name: "A", template: "not-a-template" }, "template");
  await refused({ name: "A", url: "javascript:alert(1)" }, "url");
  await refused({ name: "A", notes: "x".repeat(8001) }, "notes");
  await refused({ name: "A", voice: "typo" }, "body");

  const s = await newSeries({ name: "A" });
  const r = await call("PUT", `/api/series/${s.id}`, { name: "" });
  assert.equal(r.status, 400);
});

test("a new video in a series starts from its template only when it brings nothing of its own, and goes last", { skip }, async () => {
  const { call, newSeries, newVideo } = harness();
  const s = await newSeries({ name: "Explainers", template: "avatar-demo-split" });

  const fromSeries = await call("POST", "/api/compositions", { series_id: s.id });
  assert.equal(fromSeries.status, 201);
  assert.match(fromSeries.body.html, /data-slot="demo"/);
  assert.match(fromSeries.body.html, /top:50%/, "the split layout, the series' template");
  assert.equal(fromSeries.body.name, "Avatar and demo, split");
  assert.equal(fromSeries.body.series_id, s.id);
  assert.equal(fromSeries.body.position, 1);

  const ownHtml = await newVideo({ series_id: s.id, name: "Own", html: '<div id="root" data-composition-id="own"></div>' });
  assert.equal(ownHtml.html, '<div id="root" data-composition-id="own"></div>');
  assert.equal(ownHtml.position, 2);

  const ownTemplate = await call("POST", "/api/compositions", { series_id: s.id, template: "avatar-demo-circle" });
  assert.match(ownTemplate.body.html, /border-radius:50%/, "the template it asked for, not the series'");
  assert.equal(ownTemplate.body.position, 3);

  const sized = await call("POST", "/api/compositions", { series_id: s.id, name: "Graphic", width: 640, height: 360, duration: 2 });
  assert.equal(sized.status, 201);
  assert.doesNotMatch(sized.body.html, /data-slot=/, "a size of its own: a graphic, not the template");
  assert.equal(sized.body.position, 4);

  const plain = await newSeries({ name: "No template" });
  const noTemplate = await call("POST", "/api/compositions", { series_id: plain.id, name: "Blank" });
  assert.equal(noTemplate.status, 201);
  assert.equal(noTemplate.body.html, "");
  assert.equal(noTemplate.body.position, 1);

  const loose = await newVideo({ name: "Loose" });
  assert.equal(loose.series_id, null);
  assert.equal(loose.position, null);

  const missing = await call("POST", "/api/compositions", { series_id: "gone", name: "x" });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /series_id/);
});

test("?series_id lists one series in order or the videos in none; without it, every video", { skip }, async () => {
  const { db, call, newSeries, newVideo } = harness();
  const s = await newSeries({ name: "S" });
  const first = await newVideo({ name: "First", series_id: s.id });
  const second = await newVideo({ name: "Second", series_id: s.id });
  const loose = await newVideo({ name: "Loose" });
  // A video whose series is gone (deleted while it was being added) is in none.
  db.prepare("INSERT INTO compositions (id, name, series_id, position) VALUES ('orphan', 'Orphan', 'gone', 1)").run();
  await call("PUT", `/api/compositions/${first.id}`, { position: 3 });

  const inSeries = await call("GET", `/api/compositions?series_id=${s.id}`);
  assert.deepEqual(inSeries.body.map((v: { id: string }) => v.id), [second.id, first.id]);

  const none = await call("GET", "/api/compositions?series_id=none");
  assert.deepEqual(new Set(none.body.map((v: { id: string }) => v.id)), new Set([loose.id, "orphan"]));

  const all = await call("GET", "/api/compositions");
  assert.equal(all.body.length, 4);
  assert.equal((await call("GET", "/api/compositions?series_id=nope")).body.length, 0);
});

test("a video moves into a series last, within it by position, and out of it", { skip }, async () => {
  const { call, newSeries, newVideo } = harness();
  const s = await newSeries({ name: "S" });
  await newVideo({ name: "A", series_id: s.id });
  await newVideo({ name: "B", series_id: s.id });
  const v = await newVideo({ name: "Loose" });

  const tooEarly = await call("PUT", `/api/compositions/${v.id}`, { position: 1 });
  assert.equal(tooEarly.status, 400, "a place needs a series");

  const moved = await call("PUT", `/api/compositions/${v.id}`, { series_id: s.id });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.series_id, s.id);
  assert.equal(moved.body.position, 3);

  const renamed = await call("PUT", `/api/compositions/${v.id}`, { name: "Renamed", series_id: s.id });
  assert.equal(renamed.body.position, 3, "the same series again keeps its place");
  assert.equal(renamed.body.name, "Renamed");

  const placed = await call("PUT", `/api/compositions/${v.id}`, { position: 1 });
  assert.equal(placed.body.position, 1);
  assert.equal((await call("PUT", `/api/compositions/${v.id}`, { position: 0 })).status, 400);
  assert.equal((await call("PUT", `/api/compositions/${v.id}`, { position: 1.5 })).status, 400);

  const other = await newSeries({ name: "Other" });
  const there = await call("PUT", `/api/compositions/${v.id}`, { series_id: other.id, position: 7 });
  assert.equal(there.body.series_id, other.id);
  assert.equal(there.body.position, 7, "a position given with the move is kept");

  const out = await call("PUT", `/api/compositions/${v.id}`, { series_id: null });
  assert.equal(out.body.series_id, null);
  assert.equal(out.body.position, null);
  assert.equal(out.body.name, "Renamed");

  assert.equal((await call("PUT", `/api/compositions/${v.id}`, { series_id: "gone" })).status, 400);
  assert.equal((await call("PUT", `/api/compositions/${v.id}`, { series_id: 5 })).status, 400);
});

test("an order sets every place at once, and a list that leaves one out is refused", { skip }, async () => {
  const { call, newSeries, newVideo } = harness();
  const s = await newSeries({ name: "S" });
  const a = await newVideo({ name: "A", series_id: s.id });
  const b = await newVideo({ name: "B", series_id: s.id });
  const c = await newVideo({ name: "C", series_id: s.id });

  const ordered = await call("PUT", `/api/series/${s.id}/order`, { ids: [c.id, a.id, b.id] });
  assert.equal(ordered.status, 200);
  assert.deepEqual(
    ordered.body.videos.map((v: { name: string; position: number }) => [v.name, v.position]),
    [["C", 1], ["A", 2], ["B", 3]],
  );

  const short = await call("PUT", `/api/series/${s.id}/order`, { ids: [a.id, b.id] });
  assert.equal(short.status, 400);
  assert.deepEqual(short.body.problems, [`${c.id} is missing`]);
  const twice = await call("PUT", `/api/series/${s.id}/order`, { ids: [a.id, a.id, b.id, c.id] });
  assert.equal(twice.status, 400);
  assert.deepEqual(twice.body.problems, [`${a.id} is listed twice`]);
  const stranger = await newVideo({ name: "Elsewhere" });
  const foreign = await call("PUT", `/api/series/${s.id}/order`, { ids: [a.id, b.id, c.id, stranger.id] });
  assert.deepEqual(foreign.body.problems, [`${stranger.id} is not in this series`]);

  const after = await call("GET", `/api/series/${s.id}`);
  assert.deepEqual(after.body.videos.map((v: { name: string }) => v.name), ["C", "A", "B"], "a refused order changes nothing");
  assert.equal((await call("PUT", "/api/series/nope/order", { ids: [] })).status, 404);
});

test("deleting a series keeps its videos, in no series", { skip }, async () => {
  const { call, newSeries, newVideo } = harness();
  const s = await newSeries({ name: "S" });
  const keep = await newSeries({ name: "Kept" });
  const a = await newVideo({ name: "A", series_id: s.id });
  const b = await newVideo({ name: "B", series_id: s.id });
  const other = await newVideo({ name: "Other", series_id: keep.id });

  const gone = await call("DELETE", `/api/series/${s.id}`);
  assert.equal(gone.status, 200);
  assert.equal((await call("GET", `/api/series/${s.id}`)).status, 404);

  for (const v of [a, b]) {
    const row = await call("GET", `/api/compositions/${v.id}`);
    assert.equal(row.status, 200);
    assert.equal(row.body.series_id, null);
    assert.equal(row.body.position, null);
  }
  const none = await call("GET", "/api/compositions?series_id=none");
  assert.deepEqual(new Set(none.body.map((v: { id: string }) => v.id)), new Set([a.id, b.id]));
  const untouched = await call("GET", `/api/compositions/${other.id}`);
  assert.equal(untouched.body.series_id, keep.id);
  assert.deepEqual((await call("GET", "/api/series")).body.map((x: { name: string }) => x.name), ["Kept"]);
});
