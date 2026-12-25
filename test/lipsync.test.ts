import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OutputGone,
  STALL_MS,
  TAIL_SECONDS,
  RUNS_ON,
  baseEdl,
  chooseProvider,
  costUsd,
  lengthWarning,
  lipsyncAssetName,
  lipsyncKey,
  mp4Seconds,
  planBase,
  settle,
  type LipsyncJob,
  type LipsyncProvider,
  type SettleIO,
} from "../src/server/lipsync.ts";
import {
  deleteHeygenLipsync,
  estimateHeygenLipsync,
  heygenLipsync,
  submitHeygenLipsync,
  submitLipsync,
} from "../src/server/providers.ts";
import { providerSteps } from "../src/server/lipsync-providers.ts";

const NOW = Date.parse("2026-12-01T12:00:00Z");

function job(over: Partial<LipsyncJob> = {}): LipsyncJob {
  return {
    id: "l1",
    name: "Ric",
    status: "editing",
    provider: "fal",
    take_asset_ids: '["t1"]',
    audio_asset_id: "aud",
    audio_seconds: 9.14,
    estimated_cost_usd: 1,
    estimated_cost_known: 1,
    voice_src: "file:stage/tok/voice.mp3",
    edit_job_id: "edit-1",
    fal_request_id: null,
    fal_status_url: null,
    fal_response_url: null,
    heygen_lipsync_id: null,
    asset_id: null,
    error: null,
    warning: null,
    consent_by: "ric@example.com",
    consent_caller: "user",
    consent_at: "2026-12-01 11:58:00",
    created_at: "2026-12-01 11:58:00",
    updated_at: "2026-12-01 11:58:00",
    ...over,
  };
}

const SYNCING = {
  status: "syncing" as const,
  fal_request_id: "req-1",
  fal_status_url: "https://queue.fal.run/fal-ai/heygen/requests/req-1/status",
  fal_response_url: "https://queue.fal.run/fal-ai/heygen/requests/req-1",
};

function io(over: Partial<SettleIO> = {}) {
  const updates: Array<[string, unknown]> = [];
  const calls: string[] = [];
  const base: SettleIO = {
    edit: async () => ({ state: "done", url: "https://files.example/base.mp4" }),
    voiceUrl: async () => "https://files.example/voice.mp3",
    submit: async () => ({ fal_request_id: "req-1", fal_status_url: SYNCING.fal_status_url, fal_response_url: SYNCING.fal_response_url }),
    status: async () => "COMPLETED",
    result: async () => ({ videoUrl: "https://v3b.fal.media/out.mp4" }),
    keep: async () => ({ size: 1234, seconds: 9.1 }),
    discard: async (_job, outcome) => {
      calls.push(`discard:${outcome}`);
    },
    asset: async () => "asset-1",
    update: async (id, patch) => {
      updates.push([id, patch]);
    },
  };
  return { io: { ...base, ...over }, updates, calls };
}

// ── planBase ──────────────────────────────────────────────────────────

test("a short voice on a long take uses one stretch of that take, with a short tail", () => {
  const plan = planBase([{ id: "t1", name: "Take", duration: 16.7 }], 9.14);
  assert.ok(!("error" in plan));
  assert.deepEqual(plan.pieces, [{ index: 0, seconds: 9.44 }]);
  assert.equal(plan.seconds, Math.round((9.14 + TAIL_SECONDS) * 1000) / 1000);
});

test("a voice longer than one take is covered by the next takes, in order", () => {
  const plan = planBase(
    [
      { id: "t1", name: "A", duration: 10 },
      { id: "t2", name: "B", duration: 30 },
    ],
    25,
  );
  assert.ok(!("error" in plan));
  assert.deepEqual(plan.pieces, [
    { index: 0, seconds: 9.8 },
    { index: 1, seconds: 15.5 },
  ]);
});

test("not enough footage is refused before anything is spent, and says by how much", () => {
  const plan = planBase([{ id: "t1", name: "Take", duration: 16.7 }], 30);
  assert.ok("error" in plan);
  assert.match(plan.error, /30\.0 s/);
  assert.match(plan.error, /16\.5 s of footage/);
  assert.match(plan.error, /Nothing was spent/);
});

test("a take too short to use is skipped, not stretched", () => {
  const plan = planBase(
    [
      { id: "t1", name: "Blip", duration: 0.4 },
      { id: "t2", name: "Take", duration: 12 },
    ],
    5,
  );
  assert.ok(!("error" in plan));
  assert.deepEqual(plan.pieces, [{ index: 1, seconds: 5.3 }]);
});

test("per-take trimStart and maxDuration align gesture changes to exact timestamps", () => {
  const plan = planBase(
    [
      { id: "t1", name: "Intro", duration: 8.0, maxDuration: 4.2 },
      { id: "t2", name: "Count 1", duration: 4.5, maxDuration: 3.1 },
      { id: "t3", name: "Master", duration: 120, trimStart: 107.0, maxDuration: 4.5 },
    ],
    10.0,
  );
  assert.ok(!("error" in plan));
  assert.deepEqual(plan.pieces, [
    { index: 0, seconds: 4.2 },
    { index: 1, seconds: 3.1 },
    { index: 2, trimStart: 107, seconds: 3 },
  ]);
  assert.equal(plan.seconds, 10.3);

  const edl = baseEdl(
    [
      { id: "t1", name: "Intro", src: "file:stage/tok/1.mp4", duration: 8.0 },
      { id: "t2", name: "Count 1", src: "file:stage/tok/2.mp4", duration: 4.5 },
      { id: "t3", name: "Master", src: "file:stage/tok/m.mov", duration: 120 },
    ],
    plan.pieces,
    0.5,
  );
  assert.equal(edl.main.elements[0].trimStart, 0);
  assert.equal(edl.main.elements[0].duration, 4.2);
  assert.equal(edl.main.elements[2].trimStart, 107);
  assert.equal(edl.main.elements[2].duration, 3);
});

test("an out-of-bounds trimStart or maxDuration is refused before anything is spent", () => {
  const pastEnd = planBase([{ id: "t1", name: "Clip", duration: 4.5, trimStart: 5.0 }], 3);
  assert.ok("error" in pastEnd);
  assert.match(pastEnd.error, /past its end/);
  assert.match(pastEnd.error, /Nothing was spent/);

  const tooLong = planBase([{ id: "t1", name: "Clip", duration: 4.5, trimStart: 2.0, maxDuration: 3.0 }], 3);
  assert.ok("error" in tooLong);
  assert.match(tooLong.error, /runs past its end/);
  assert.match(tooLong.error, /Nothing was spent/);

  const tinyLeft = planBase([{ id: "t1", name: "Clip", duration: 4.5, trimStart: 4.1 }], 3);
  assert.ok("error" in tinyLeft);
  assert.match(tinyLeft.error, /less than 0\.5 s/);
});

test("the base EDL is vertical, cover-fitted at the anchor, and keeps each take's sound", () => {
  const edl = baseEdl(
    [
      { id: "t1", name: "A", src: "file:stage/tok/a.mov", duration: 10 },
      { id: "t2", name: "B", src: "file:stage/tok/b.mov", duration: 30 },
    ],
    [
      { index: 0, seconds: 9.8 },
      { index: 1, seconds: 15.5 },
    ],
    0.45,
  );
  assert.deepEqual(edl.output, { width: 1080, height: 1920, fps: 30 });
  assert.equal(edl.main.elements.length, 2);
  assert.deepEqual(edl.main.elements[1], {
    id: "take-2",
    type: "video",
    src: "file:stage/tok/b.mov",
    trimStart: 0,
    duration: 15.5,
    fit: "cover",
    anchor: { x: 0.45, y: 0.5 },
    sourceAudio: true,
  });
});

// ── settle ────────────────────────────────────────────────────────────

test("editing: while the cut runs, nothing changes", async () => {
  const t = io({ edit: async () => ({ state: "running" }) });
  const out = await settle(job(), t.io, NOW);
  assert.equal(out.status, "editing");
  assert.equal(out.phase, "running");
  assert.equal(t.updates.length, 0);
});

test("editing: a finished cut is sent to fal with the voice, and the job moves to syncing", async () => {
  let sent: string[] = [];
  const t = io({
    submit: async (v, a) => {
      sent = [v, a];
      return { fal_request_id: "req-1", fal_status_url: SYNCING.fal_status_url, fal_response_url: SYNCING.fal_response_url };
    },
  });
  const out = await settle(job(), t.io, NOW);
  assert.deepEqual(sent, ["https://files.example/base.mp4", "https://files.example/voice.mp3"]);
  assert.equal(out.status, "syncing");
  assert.deepEqual(t.updates, [["l1", SYNCING]]);
});

test("editing: a failed cut fails the job with the service's reason", async () => {
  const t = io({ edit: async () => ({ state: "failed", error: "ffmpeg exited 1" }) });
  const out = await settle(job(), t.io, NOW);
  assert.equal(out.status, "failed");
  assert.match(out.error ?? "", /Cutting the takes failed: ffmpeg exited 1/);
});

test("editing: the services not answering leaves the job to the next look", async () => {
  const t = io({
    edit: async () => {
      throw new Error("503");
    },
  });
  const out = await settle(job(), t.io, NOW);
  assert.equal(out.status, "editing");
  assert.equal(t.updates.length, 0);
});

test("editing: a cut running past two hours is failed", async () => {
  const t = io({ edit: async () => ({ state: "running" }) });
  const out = await settle(job(), t.io, NOW + STALL_MS);
  assert.equal(out.status, "failed");
});

test("syncing: a finished clip is kept, named as generated, and fal's copy dropped", async () => {
  let keptKey = "";
  const t = io({
    keep: async (_url, key) => {
      keptKey = key;
      return { size: 99, seconds: 9.1 };
    },
  });
  const out = await settle(job(SYNCING), t.io, NOW);
  assert.equal(out.status, "completed");
  assert.equal(out.asset_id, "asset-1");
  assert.equal(out.warning, null);
  assert.equal(keptKey, "lipsync/req-1.mp4");
  assert.deepEqual(t.calls, ["discard:completed"]);
  assert.deepEqual(t.updates, [["l1", { status: "completed", asset_id: "asset-1", warning: null }]]);
});

test("syncing: a clip much shorter than the voice is kept but flagged", async () => {
  const t = io({ keep: async () => ({ size: 99, seconds: 6 }) });
  const out = await settle(job(SYNCING), t.io, NOW);
  assert.equal(out.status, "completed");
  assert.match(out.warning ?? "", /6\.0 s but the voice 9\.1 s/);
});

test("syncing: fal's error fails the job; an expired output says so", async () => {
  const a = await settle(job(SYNCING), io({ result: async () => ({ error: "Input video's audio is missing" }) }).io, NOW);
  assert.equal(a.status, "failed");
  assert.match(a.error ?? "", /audio is missing/);
  const b = await settle(
    job(SYNCING),
    io({
      keep: async () => {
        throw new OutputGone("404");
      },
    }).io,
    NOW,
  );
  assert.match(b.error ?? "", /expired at fal\.ai/);
});

test("syncing: still in fal's queue reports the phase and writes nothing", async () => {
  const t = io({ status: async () => "IN_QUEUE" });
  const out = await settle(job(SYNCING), t.io, NOW);
  assert.equal(out.status, "syncing");
  assert.equal(out.phase, "queued");
  assert.equal(t.updates.length, 0);
});

test("a finished or failed job is left alone", async () => {
  const t = io();
  assert.equal((await settle(job({ status: "completed" }), t.io, NOW)).status, "completed");
  assert.equal((await settle(job({ status: "failed" }), t.io, NOW)).status, "failed");
  assert.equal(t.updates.length, 0);
});

// ── helpers ───────────────────────────────────────────────────────────

test("cost, key and name", () => {
  assert.equal(costUsd(9.14), 1);
  assert.equal(lipsyncKey("req-1"), "lipsync/req-1.mp4");
  assert.equal(lipsyncAssetName("Ric on agents"), "Ric on agents (AI generated).mp4");
  assert.equal(lengthWarning(null, 9), null);
  assert.equal(lengthWarning(9.3, 9), null);
});

function mvhd(version: 0 | 1, timescale: number, duration: number): Uint8Array {
  const body = version === 1 ? 4 + 8 + 8 + 4 + 8 : 4 + 4 + 4 + 4 + 4;
  const buf = new Uint8Array(8 + body + 80);
  const v = new DataView(buf.buffer);
  v.setUint32(0, 8 + body + 80);
  buf.set([0x6d, 0x76, 0x68, 0x64], 4); // "mvhd"
  v.setUint8(8, version);
  if (version === 1) {
    v.setUint32(8 + 20, timescale);
    v.setBigUint64(8 + 24, BigInt(duration));
  } else {
    v.setUint32(8 + 12, timescale);
    v.setUint32(8 + 16, duration);
  }
  const padded = new Uint8Array(64 + buf.length);
  padded.set(buf, 64);
  return padded;
}

test("an MP4's length comes from its movie header, at the start or the end of the file", () => {
  assert.equal(mp4Seconds(mvhd(0, 1000, 9100)), 9.1);
  assert.equal(mp4Seconds(mvhd(1, 90000, 819000)), 9.1);
  assert.equal(mp4Seconds(new Uint8Array(200), mvhd(0, 600, 5460)), 9.1);
  assert.equal(mp4Seconds(new Uint8Array(200)), null);
});

test("lip sync asks fal to keep nothing and sends the two links", async () => {
  const sent: Array<{ url: string; init?: RequestInit }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), init });
    return Response.json({ request_id: "req-1", status_url: "https://queue.fal.run/x/status", response_url: "https://queue.fal.run/x" });
  }) as typeof fetch;
  try {
    const out = await submitLipsync("fal-key", { videoUrl: "https://files.example/base.mp4", audioUrl: "https://files.example/v.mp3" });
    assert.equal(out.request_id, "req-1");
  } finally {
    globalThis.fetch = real;
  }
  const headers = new Headers(sent[0].init?.headers);
  assert.equal(sent[0].url, "https://queue.fal.run/fal-ai/heygen/v3/lipsync/precision");
  assert.equal(headers.get("authorization"), "Key fal-key");
  assert.equal(headers.get("x-fal-store-io"), "0");
  assert.deepEqual(JSON.parse(String(sent[0].init?.body)), {
    video_url: "https://files.example/base.mp4",
    audio_url: "https://files.example/v.mp3",
  });
});

// ── provider choice ───────────────────────────────────────────────────

function keys(connected: Partial<Record<LipsyncProvider, string>>) {
  return async (p: LipsyncProvider) => connected[p] ?? null;
}

test("no provider asked: HeyGen when connected, else fal.ai, else both are named as missing", async () => {
  assert.deepEqual(await chooseProvider(undefined, keys({ heygen: "hg", fal: "fk" })), { provider: "heygen", key: "hg" });
  assert.deepEqual(await chooseProvider(undefined, keys({ fal: "fk" })), { provider: "fal", key: "fk" });
  assert.deepEqual(await chooseProvider(undefined, keys({ heygen: "hg" })), { provider: "heygen", key: "hg" });
  assert.deepEqual(await chooseProvider(undefined, keys({})), { missing: ["heygen", "fal"] });
});

test("a provider asked for is used, or refused when it is not connected, never swapped for the other", async () => {
  assert.deepEqual(await chooseProvider("fal", keys({ heygen: "hg", fal: "fk" })), { provider: "fal", key: "fk" });
  assert.deepEqual(await chooseProvider("heygen", keys({ fal: "fk" })), { missing: ["heygen"] });
  assert.deepEqual(await chooseProvider("fal", keys({ heygen: "hg" })), { missing: ["fal"] });
});

test("each provider says whose account it runs on and whose terms apply", () => {
  assert.equal(RUNS_ON.heygen, "Runs on your HeyGen account. HeyGen's terms apply to the video and voice you send.");
  assert.equal(RUNS_ON.fal, "Runs on your fal.ai account, with HeyGen's model; fal's and HeyGen's terms apply.");
});

// ── settle, HeyGen direct ─────────────────────────────────────────────

const HEYGEN_SYNCING = { status: "syncing" as const, provider: "heygen" as const, heygen_lipsync_id: "hg-1" };

test("heygen: a finished cut is submitted with the job, and the job stores HeyGen's id", async () => {
  let seenJob: LipsyncJob | null = null;
  const t = io({
    submit: async (_v, _a, j) => {
      seenJob = j;
      return { heygen_lipsync_id: "hg-1" };
    },
  });
  const out = await settle(job({ provider: "heygen" }), t.io, NOW);
  assert.equal(out.status, "syncing");
  assert.equal(seenJob!.id, "l1");
  assert.deepEqual(t.updates, [["l1", { status: "syncing", heygen_lipsync_id: "hg-1" }]]);
});

test("heygen: a completed job is saved under its own key, then HeyGen's copy is deleted", async () => {
  const order: string[] = [];
  let keptKey = "";
  const t = io({
    keep: async (_url, key) => {
      keptKey = key;
      order.push("keep");
      return { size: 99, seconds: 9.1 };
    },
    update: async (_id, patch) => {
      order.push(`update:${patch.status ?? "warning"}`);
    },
    discard: async (_job, outcome) => {
      order.push(`discard:${outcome}`);
    },
  });
  const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
  assert.equal(out.status, "completed");
  assert.equal(out.warning, null);
  assert.equal(keptKey, "lipsync/heygen-hg-1.mp4");
  assert.deepEqual(order, ["keep", "update:completed", "discard:completed"]);
});

test("heygen: a delete that fails keeps the clip and becomes a warning, next to a length warning", async () => {
  const t = io({
    keep: async () => ({ size: 99, seconds: 6 }),
    discard: async () => "The clip is saved here, but deleting HeyGen's copy failed (HeyGen answered 500: boom).",
  });
  const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
  assert.equal(out.status, "completed");
  assert.equal(out.asset_id, "asset-1");
  assert.match(out.warning ?? "", /6\.0 s but the voice 9\.1 s/);
  assert.match(out.warning ?? "", /deleting HeyGen's copy failed/);
  assert.equal(t.updates.length, 2);
  assert.deepEqual(t.updates[1], ["l1", { warning: out.warning }]);
});

test("heygen: a delete that throws anyway never fails a saved clip", async () => {
  const t = io({
    discard: async () => {
      throw new Error("network");
    },
  });
  const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
  assert.equal(out.status, "completed");
  assert.equal(out.warning, null);
  assert.equal(t.updates.length, 1);
});

test("heygen: a failed job fails with HeyGen's reason and is deleted at HeyGen", async () => {
  const t = io({ result: async () => ({ error: "HeyGen could not lip-sync this: no face found" }) });
  const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
  assert.equal(out.status, "failed");
  assert.match(out.error ?? "", /no face found/);
  assert.deepEqual(t.calls, ["discard:failed"]);
  assert.deepEqual(t.updates, [["l1", { status: "failed", error: "HeyGen could not lip-sync this: no face found" }]]);
});

test("heygen: a failed job whose delete fails also says so", async () => {
  const t = io({
    result: async () => ({ error: "HeyGen could not lip-sync this: no face found" }),
    discard: async () => "Deleting the failed job at HeyGen failed too (HeyGen answered 401: unauthorized).",
  });
  const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
  assert.equal(out.status, "failed");
  assert.match(out.warning ?? "", /Deleting the failed job at HeyGen failed too/);
  assert.deepEqual(t.updates[1], ["l1", { warning: out.warning }]);
});

test("heygen: a transient answer (429) leaves the job as it is for the next look", async () => {
  const t = io({
    status: async () => {
      throw new Error("HeyGen answered 429: rate_limit_exceeded");
    },
  });
  const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
  assert.equal(out.status, "syncing");
  assert.equal(t.updates.length, 0);
  assert.deepEqual(t.calls, []);
});

test("heygen: still pending or running reports the phase; past two hours it fails naming HeyGen", async () => {
  const pending = await settle(job(HEYGEN_SYNCING), io({ status: async () => "IN_QUEUE" }).io, NOW);
  assert.equal(pending.phase, "queued");
  const running = await settle(job(HEYGEN_SYNCING), io({ status: async () => "IN_PROGRESS" }).io, NOW);
  assert.equal(running.phase, "running");
  const t = io({ status: async () => "IN_PROGRESS" });
  const stalled = await settle(job(HEYGEN_SYNCING), t.io, NOW + STALL_MS);
  assert.equal(stalled.status, "failed");
  assert.match(stalled.error ?? "", /^HeyGen did not finish within 2 hours/);
  assert.deepEqual(t.calls, ["discard:failed"]);
});

test("fal: a failed job still writes only the failure (fal's own cleanup is the IO's no-op)", async () => {
  const t = io({ result: async () => ({ error: "Input video's audio is missing" }) });
  await settle(job(SYNCING), t.io, NOW);
  assert.deepEqual(t.updates, [["l1", { status: "failed", error: "Input video's audio is missing" }]]);
});

// ── HeyGen API calls ──────────────────────────────────────────────────

async function withFetch<T>(answer: (url: string, init?: RequestInit) => Response, fn: () => Promise<T>) {
  const sent: Array<{ url: string; init?: RequestInit }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), init });
    return answer(String(url), init);
  }) as typeof fetch;
  try {
    return { out: await fn(), sent };
  } finally {
    globalThis.fetch = real;
  }
}

test("heygen: a lip sync is created in precision mode, keeping the source's format, idempotent on the job id", async () => {
  const { out, sent } = await withFetch(
    () => Response.json({ data: { lipsync_id: "hg-1" } }),
    () =>
      submitHeygenLipsync("hg-key", {
        videoUrl: "https://files.example/base.mp4",
        audioUrl: "https://files.example/v.mp3",
        title: "Ric",
        idempotencyKey: "l1",
      }),
  );
  assert.equal(out, "hg-1");
  assert.equal(sent[0].url, "https://api.heygen.com/v3/lipsyncs");
  assert.equal(sent[0].init?.method, "POST");
  const headers = new Headers(sent[0].init?.headers);
  assert.equal(headers.get("x-api-key"), "hg-key");
  assert.equal(headers.get("idempotency-key"), "l1");
  assert.deepEqual(JSON.parse(String(sent[0].init?.body)), {
    video: { type: "url", url: "https://files.example/base.mp4" },
    audio: { type: "url", url: "https://files.example/v.mp3" },
    mode: "precision",
    keep_the_same_format: true,
    title: "Ric",
  });
});

test("heygen: a job's state is read from the data wrapper; errors keep HeyGen's code", async () => {
  const done = await withFetch(
    () => Response.json({ data: { id: "hg-1", status: "completed", video_url: "https://cdn.heygen.example/out.mp4", duration: 9.4 } }),
    () => heygenLipsync("hg-key", "hg-1"),
  );
  assert.equal(done.sent[0].url, "https://api.heygen.com/v3/lipsyncs/hg-1");
  assert.deepEqual(done.out, { status: "completed", video_url: "https://cdn.heygen.example/out.mp4", failure_message: null, failure_code: null });

  const failed = await withFetch(
    () => Response.json({ data: { id: "hg-1", status: "failed", failure_message: "No face detected", failure_code: "no_face" } }),
    () => heygenLipsync("hg-key", "hg-1"),
  );
  assert.equal(failed.out.failure_message, "No face detected");

  await assert.rejects(
    withFetch(
      () => Response.json({ error: { code: "rate_limit_exceeded", message: "Too many requests." } }, { status: 429 }),
      () => heygenLipsync("hg-key", "hg-1"),
    ),
    (err: { status: number; provider: string; message: string }) =>
      err.status === 429 && err.provider === "heygen" && /HeyGen answered 429: rate_limit_exceeded/.test(err.message),
  );
});

test("heygen: deleting a job already gone counts as deleted; any other refusal throws", async () => {
  const gone = await withFetch(() => new Response("{}", { status: 404 }), () => deleteHeygenLipsync("hg-key", "hg-1"));
  assert.equal(gone.sent[0].init?.method, "DELETE");
  assert.equal(gone.sent[0].url, "https://api.heygen.com/v3/lipsyncs/hg-1");
  await assert.rejects(
    withFetch(() => new Response("oops", { status: 500 }), () => deleteHeygenLipsync("hg-key", "hg-1")),
    /HeyGen answered 500/,
  );
});

test("heygen: the price is HeyGen's own estimate for the account, rounded up; unpriceable accounts say so", async () => {
  const priced = await withFetch(
    () => Response.json({ data: { cost_unit: "api_credit", estimated_cost: 0.28333333333333333 } }),
    () => estimateHeygenLipsync("hg-key", 9.44),
  );
  assert.deepEqual(priced.out, { usd: 0.29 });
  assert.equal(priced.sent[0].url, "https://api.heygen.com/v3/pricing/estimate");
  const body = JSON.parse(String(priced.sent[0].init?.body));
  assert.equal(body.type, "POST /v3/lipsyncs");
  assert.equal(body.duration_seconds, 9.44);
  assert.equal(body.body.mode, "precision");

  const unknown = await withFetch(
    () => Response.json({ error: { code: "not_estimable", message: "Cannot price this account." } }, { status: 422 }),
    () => estimateHeygenLipsync("hg-key", 9.44),
  );
  assert.ok("unknown" in unknown.out);

  await assert.rejects(
    withFetch(
      () => Response.json({ error: { code: "unauthorized", message: "Invalid or expired API key." } }, { status: 401 }),
      () => estimateHeygenLipsync("bad", 9.44),
    ),
    /HeyGen answered 401: unauthorized/,
  );
});

// ── settle through the real HeyGen steps (HTTP answers faked) ─────────

function heygenWorld(routes: (method: string, url: string) => Response) {
  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    seen.push(`${method} ${url}`);
    return routes(method, String(url));
  }) as typeof fetch;
  return { seen, restore: () => (globalThis.fetch = real) };
}

function heygenIO(over: Partial<SettleIO> = {}) {
  const steps = providerSteps("heygen", "hg-key");
  return io({ ...steps, ...over });
}

test("heygen steps: 429 while polling leaves the job for the next look", async () => {
  const w = heygenWorld(() => Response.json({ error: { code: "rate_limit_exceeded", message: "Too many requests." } }, { status: 429 }));
  try {
    const t = heygenIO();
    const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
    assert.equal(out.status, "syncing");
    assert.equal(t.updates.length, 0);
    assert.deepEqual(w.seen, ["GET https://api.heygen.com/v3/lipsyncs/hg-1"]);
  } finally {
    w.restore();
  }
});

test("heygen steps: completed is saved from HeyGen's link, then deleted at HeyGen", async () => {
  const w = heygenWorld((method) =>
    method === "DELETE"
      ? Response.json({ data: { id: "hg-1" } })
      : Response.json({ data: { id: "hg-1", status: "completed", video_url: "https://cdn.heygen.example/out.mp4" } }),
  );
  try {
    let keptFrom = "";
    const t = heygenIO({
      keep: async (url) => {
        keptFrom = url;
        return { size: 99, seconds: 9.1 };
      },
    });
    const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
    assert.equal(out.status, "completed");
    assert.equal(out.warning, null);
    assert.equal(keptFrom, "https://cdn.heygen.example/out.mp4");
    assert.equal(w.seen.at(-1), "DELETE https://api.heygen.com/v3/lipsyncs/hg-1");
  } finally {
    w.restore();
  }
});

test("heygen steps: a refused delete after saving becomes the job's warning", async () => {
  const w = heygenWorld((method) =>
    method === "DELETE"
      ? new Response("upstream down", { status: 503 })
      : Response.json({ data: { id: "hg-1", status: "completed", video_url: "https://cdn.heygen.example/out.mp4" } }),
  );
  try {
    const t = heygenIO();
    const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
    assert.equal(out.status, "completed");
    assert.match(out.warning ?? "", /deleting HeyGen's copy failed \(HeyGen answered 503: upstream down\)/);
  } finally {
    w.restore();
  }
});

test("heygen steps: failed at HeyGen fails the job with its message, and the job is deleted there", async () => {
  const w = heygenWorld((method) =>
    method === "DELETE"
      ? Response.json({ data: { id: "hg-1" } })
      : Response.json({ data: { id: "hg-1", status: "failed", failure_message: "No face detected in the video", failure_code: "no_face" } }),
  );
  try {
    const t = heygenIO();
    const out = await settle(job(HEYGEN_SYNCING), t.io, NOW);
    assert.equal(out.status, "failed");
    assert.equal(out.error, "HeyGen could not lip-sync this: No face detected in the video");
    assert.equal(out.warning ?? null, null);
    assert.equal(w.seen.at(-1), "DELETE https://api.heygen.com/v3/lipsyncs/hg-1");
  } finally {
    w.restore();
  }
});

test("heygen steps: a job gone at HeyGen (404) fails instead of polling forever", async () => {
  const w = heygenWorld(() => Response.json({ error: { code: "not_found", message: "Lipsync not found." } }, { status: 404 }));
  try {
    const out = await settle(job(HEYGEN_SYNCING), heygenIO().io, NOW);
    assert.equal(out.status, "failed");
    assert.match(out.error ?? "", /HeyGen answered 404: not_found/);
  } finally {
    w.restore();
  }
});

test("fal steps: a failed request deletes nothing at fal", async () => {
  const w = heygenWorld(() => {
    throw new Error("no request expected");
  });
  try {
    const note = await providerSteps("fal", "fk").discard(job(SYNCING), "failed");
    assert.equal(note, undefined);
    assert.deepEqual(w.seen, []);
  } finally {
    w.restore();
  }
});
