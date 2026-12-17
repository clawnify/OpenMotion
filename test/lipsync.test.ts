import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OutputGone,
  STALL_MS,
  TAIL_SECONDS,
  baseEdl,
  costUsd,
  lengthWarning,
  lipsyncAssetName,
  lipsyncKey,
  mp4Seconds,
  planBase,
  settle,
  type LipsyncJob,
  type SettleIO,
} from "../src/server/lipsync.ts";
import { submitLipsync } from "../src/server/providers.ts";

const NOW = Date.parse("2026-12-01T12:00:00Z");

function job(over: Partial<LipsyncJob> = {}): LipsyncJob {
  return {
    id: "l1",
    name: "Ric",
    status: "editing",
    take_asset_ids: '["t1"]',
    audio_asset_id: "aud",
    audio_seconds: 9.14,
    estimated_cost_usd: 1,
    voice_src: "file:stage/tok/voice.mp3",
    edit_job_id: "edit-1",
    fal_request_id: null,
    fal_status_url: null,
    fal_response_url: null,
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
    submit: async () => ({ request_id: "req-1", status_url: SYNCING.fal_status_url, response_url: SYNCING.fal_response_url }),
    status: async () => "COMPLETED",
    result: async () => ({ videoUrl: "https://v3b.fal.media/out.mp4" }),
    keep: async () => ({ size: 1234, seconds: 9.1 }),
    discard: async () => {
      calls.push("discard");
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
      return { request_id: "req-1", status_url: SYNCING.fal_status_url, response_url: SYNCING.fal_response_url };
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
  assert.deepEqual(t.calls, ["discard"]);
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
