import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_NOTES_CHARS,
  STALL_MS,
  formatAnalysisNotes,
  leadingTags,
  normalizeTakesResult,
  parseClock,
  settle,
  type AnalysisJob,
  type SettleIO,
} from "../src/server/analyze.ts";

const NOW = Date.parse("2026-12-14T18:00:00Z");

function job(over: Partial<AnalysisJob> = {}): AnalysisJob {
  return {
    id: "a1",
    asset_id: "vid1",
    mode: "takes",
    prompt: "Index takes",
    save_notes: 1,
    status: "analyzing",
    service_job_id: "svc-1",
    result: null,
    notes_written: null,
    error: null,
    created_at: "2026-12-14 17:58:00",
    updated_at: "2026-12-14 17:58:00",
    ...over,
  };
}

function io(over: Partial<SettleIO> = {}) {
  const updates: Array<[string, unknown]> = [];
  const savedNotes: Array<[string, string]> = [];
  const base: SettleIO = {
    poll: async () => ({ status: "running" }),
    existingNotes: async () => null,
    saveNotes: async (assetId, notes) => {
      savedNotes.push([assetId, notes]);
    },
    update: async (id, patch) => {
      updates.push([id, patch]);
    },
  };
  return { io: { ...base, ...over }, updates, savedNotes };
}

test("parseClock reads H:MM:SS, MM:SS, decimals and numbers", () => {
  assert.equal(parseClock("0:01:42"), 102);
  assert.equal(parseClock("01:05.5"), 65.5);
  assert.equal(parseClock("12.3"), 12.3);
  assert.equal(parseClock(8.25), 8.25);
  assert.equal(parseClock("bad"), null);
  assert.equal(parseClock(null), null);
});

test("normalizeTakesResult attaches numeric start_seconds and end_seconds", () => {
  const out = normalizeTakesResult({
    summary: "Consistent talking-head shoot.",
    framing: "Vertical 1080x1920, centered, dark sweater.",
    beats: [
      {
        start: "0:00:01",
        end: "0:00:09",
        energy: "high",
        gesture: "open hands explaining",
        expression: "direct gaze",
        best_for: "hook",
      },
      {
        start: "0:01:42",
        end: "0:01:46.5",
        energy: "medium",
        gesture: "1 finger raised",
        expression: "focused",
        best_for: "point 1",
      },
    ],
  });
  assert.ok(out);
  assert.equal(out.beats.length, 2);
  assert.equal(out.beats[0].start_seconds, 1);
  assert.equal(out.beats[0].end_seconds, 9);
  assert.equal(out.beats[1].start_seconds, 102);
  assert.equal(out.beats[1].end_seconds, 106.5);
});

test("formatAnalysisNotes preserves leading bracket tags and caps length", () => {
  assert.equal(leadingTags("[main take][set:img0157] old text"), "[main take][set:img0157]");
  assert.equal(leadingTags("no tags here"), "");

  const notes = formatAnalysisNotes(
    "takes",
    {
      summary: "2m shoot.",
      framing: "Centered, cream wall.",
      beats: [
        {
          start: "0:00:01",
          end: "0:00:09",
          energy: "high",
          gesture: "open hands",
          expression: "direct",
          best_for: "opener",
        },
      ],
    },
    "[main take][set:img0157] Previous note",
  );
  assert.ok(notes);
  assert.ok(notes.startsWith("[main take][set:img0157] Centered, cream wall. 2m shoot."));
  assert.match(notes, /0:01-0:09 \[high\] open hands, direct \(opener\)/);

  const long = formatAnalysisNotes("general", "x".repeat(MAX_NOTES_CHARS + 500), null);
  assert.ok(long);
  assert.equal(long.length, MAX_NOTES_CHARS);
  assert.ok(long.endsWith("..."));
});

test("settle leaves a running job in place and fails a stalled one", async () => {
  const t1 = io({ poll: async () => ({ status: "running" }) });
  const r1 = await settle(job(), t1.io, NOW);
  assert.equal(r1.status, "analyzing");
  assert.equal(r1.phase, "running");
  assert.equal(t1.updates.length, 0);

  const t2 = io({ poll: async () => ({ status: "running" }) });
  const r2 = await settle(job(), t2.io, NOW + STALL_MS);
  assert.equal(r2.status, "failed");
  assert.match(r2.error ?? "", /30 minutes/);
});

test("settle completes a takes job, saves formatted notes preserving tags, and returns parsed result", async () => {
  const raw = {
    summary: "Clean shoot.",
    framing: "Vertical centered.",
    beats: [
      {
        start: "0:01:42",
        end: "0:01:46",
        energy: "medium",
        gesture: "1 finger",
        expression: "direct",
        best_for: "point 1",
      },
    ],
  };
  const t = io({
    poll: async () => ({ status: "done", result: raw }),
    existingNotes: async () => "[main take] old",
  });
  const out = await settle(job(), t.io, NOW);
  assert.equal(out.status, "completed");
  assert.equal(t.savedNotes.length, 1);
  assert.equal(t.savedNotes[0][0], "vid1");
  assert.ok(t.savedNotes[0][1].startsWith("[main take] Vertical centered."));
  const res = out.result as { beats: Array<{ start_seconds: number }> };
  assert.equal(res.beats[0].start_seconds, 102);
});

test("settle respects save_notes = 0 on ad-hoc prompts", async () => {
  const t = io({ poll: async () => ({ status: "done", result: "Modal opens at 0:00:14." }) });
  const out = await settle(job({ mode: "general", save_notes: 0 }), t.io, NOW);
  assert.equal(out.status, "completed");
  assert.equal(out.result, "Modal opens at 0:00:14.");
  assert.equal(out.notes_written, null);
  assert.equal(t.savedNotes.length, 0);
});

test("settle records failures and ignores transient poll errors", async () => {
  const t1 = io({ poll: async () => ({ status: "failed", detail: "video unreadable" }) });
  const r1 = await settle(job(), t1.io, NOW);
  assert.equal(r1.status, "failed");
  assert.equal(r1.error, "video unreadable");

  const t2 = io({
    poll: async () => {
      throw new Error("503");
    },
  });
  const r2 = await settle(job(), t2.io, NOW);
  assert.equal(r2.status, "analyzing");
  assert.equal(t2.updates.length, 0);
});
