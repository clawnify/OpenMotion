// Video visual analysis: watches an uploaded video through Clawnify Services
// (/video/analyze) and extracts timestamped visual beats (gestures, expression,
// framing, motion energy) or answers a custom question about the footage.
//
// One row per job in analysis_jobs. Like lipsync_jobs and render_jobs, nothing
// runs on a clock: whoever reads a job brings it up to date, and every step is
// safe to run twice. Pure: the routes in index.ts hand in the services call
// and D1 writes.

export const STALL_MS = 30 * 60 * 1000;
export const MAX_NOTES_CHARS = 2000;

export type AnalysisMode = "takes" | "general";

export const TAKES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "framing", "beats"],
  properties: {
    summary: { type: "string" },
    framing: { type: "string" },
    beats: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["start", "end", "energy", "gesture", "expression", "best_for"],
        properties: {
          start: { type: "string" },
          end: { type: "string" },
          energy: { type: "string", enum: ["low", "medium", "high"] },
          gesture: { type: "string" },
          expression: { type: "string" },
          best_for: { type: "string" },
        },
      },
    },
  },
} as const;

export const TAKES_PROMPT = [
  "Index this recorded video by visual look, posture, hand gestures, facial expression, and motion energy — NOT by transcript wording.",
  "Ignore setup frames at the very start or reaching to stop the recording at the very end.",
  "For framing: describe camera orientation, subject centering, clothing, and background concisely (one sentence).",
  "For beats: split the usable footage into non-overlapping segments (at least 1.5 seconds each) wherever the gesture, expression, head angle, or energy clearly changes.",
  "Call out specific reusable cues: counting fingers (1, 2, 3), open hands explaining, wide reveal gesture, pointing, clasped hands, warm smile, eyebrow raise, head tilt/questioning, looking away/thinking pause, or steady neutral talking head.",
  "Rate each beat's motion energy honestly: low (hands down / minimal head motion), medium (subtle gestures or steady talking), or high (active hand gestures, big reveal, lean-in, animated smile).",
  "Give every start and end time as H:MM:SS on the video's clock, and keep each text field crisp and short.",
].join(" ");

export interface TakeBeat {
  start: string;
  end: string;
  start_seconds: number | null;
  end_seconds: number | null;
  energy: "low" | "medium" | "high";
  gesture: string;
  expression: string;
  best_for: string;
}

export interface TakesResult {
  summary: string;
  framing: string;
  beats: TakeBeat[];
}

export interface AnalysisJob {
  id: string;
  asset_id: string;
  mode: AnalysisMode;
  prompt: string;
  save_notes: number;
  status: "analyzing" | "completed" | "failed";
  service_job_id: string;
  result: string | null;
  notes_written: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export type AnalysisView = Omit<AnalysisJob, "result"> & {
  result: unknown;
  phase?: "running";
};

export type PollOutcome =
  | { status: "running" }
  | { status: "done"; result: unknown }
  | { status: "failed"; detail: string };

export interface SettleIO {
  poll(serviceJobId: string): Promise<PollOutcome>;
  existingNotes(assetId: string): Promise<string | null>;
  saveNotes(assetId: string, notes: string): Promise<void>;
  update(
    id: string,
    patch: Partial<Pick<AnalysisJob, "status" | "result" | "notes_written" | "error">>,
  ): Promise<void>;
}

/** Parse H:MM:SS, MM:SS, or raw seconds into seconds, or null if unreadable. */
export function parseClock(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return round2(raw);
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return round2(Number(s));
  const parts = s.split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return round2(nums[0] * 60 + nums[1]);
  return round2(nums[0] * 3600 + nums[1] * 60 + nums[2]);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function fmtClock(seconds: number | null, fallback: string): string {
  if (seconds === null) return fallback.replace(/^0:/, "");
  const total = Math.max(0, Math.round(seconds * 10) / 10);
  const mins = Math.floor(total / 60);
  const secs = total - mins * 60;
  const whole = Math.floor(secs);
  const frac = Math.round((secs - whole) * 10);
  const secStr = frac > 0 ? `${String(whole).padStart(2, "0")}.${frac}` : String(whole).padStart(2, "0");
  return `${mins}:${secStr}`;
}

/** Attach numeric start_seconds / end_seconds to a structured takes result. */
export function normalizeTakesResult(raw: unknown): TakesResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  const framing = typeof obj.framing === "string" ? obj.framing.trim() : "";
  const rawBeats = Array.isArray(obj.beats) ? obj.beats : [];
  const beats: TakeBeat[] = [];
  for (const item of rawBeats) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const b = item as Record<string, unknown>;
    const start = typeof b.start === "string" ? b.start.trim() : String(b.start ?? "");
    const end = typeof b.end === "string" ? b.end.trim() : String(b.end ?? "");
    const startSec = parseClock(b.start);
    const endSec = parseClock(b.end);
    const energy = b.energy === "low" || b.energy === "high" ? b.energy : "medium";
    const gesture = typeof b.gesture === "string" ? b.gesture.trim() : "";
    const expression = typeof b.expression === "string" ? b.expression.trim() : "";
    const bestFor = typeof b.best_for === "string" ? b.best_for.trim() : "";
    if (!start && startSec === null) continue;
    beats.push({
      start,
      end,
      start_seconds: startSec,
      end_seconds: endSec,
      energy,
      gesture,
      expression,
      best_for: bestFor,
    });
  }
  if (!summary && !framing && beats.length === 0) return null;
  return { summary, framing, beats };
}

/** Leading bracket tags on an asset's notes (e.g. "[main take][set:img0157]"). */
export function leadingTags(notes: string | null | undefined): string {
  if (!notes) return "";
  const m = notes.trimStart().match(/^((?:\[[^\]\n]{1,60}\]\s*)+)/);
  return m ? m[1].trim() : "";
}

/** Format a compact, agent- and human-readable asset note (<= MAX_NOTES_CHARS). */
export function formatAnalysisNotes(
  mode: AnalysisMode,
  result: unknown,
  existingNotes: string | null | undefined,
): string | null {
  const prefix = leadingTags(existingNotes);
  let body = "";

  if (mode === "takes") {
    const takes = normalizeTakesResult(result);
    if (!takes) return null;
    const header = [takes.framing, takes.summary].filter(Boolean).join(" ").trim();
    const lines = takes.beats.map((b) => {
      const span = `${fmtClock(b.start_seconds, b.start)}-${fmtClock(b.end_seconds, b.end)}`;
      const cues = [b.gesture, b.expression].filter(Boolean).join(", ");
      const role = b.best_for ? ` (${b.best_for})` : "";
      return `${span} [${b.energy}] ${cues}${role}`.trim();
    });
    body = [header, lines.length ? `Beats:\n${lines.join("\n")}` : ""].filter(Boolean).join("\n");
  } else if (typeof result === "string") {
    body = result.trim();
  } else if (result && typeof result === "object") {
    body = JSON.stringify(result);
  }

  if (!body) return null;
  const combined = prefix ? `${prefix} ${body}` : body;
  if (combined.length <= MAX_NOTES_CHARS) return combined;
  return `${combined.slice(0, MAX_NOTES_CHARS - 3).trimEnd()}...`;
}

export function parseResult(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function jobView(job: AnalysisJob, phase?: "running"): AnalysisView {
  const { result, ...rest } = job;
  return {
    ...rest,
    result: parseResult(result),
    ...(phase ? { phase } : {}),
  };
}

export async function settle(job: AnalysisJob, io: SettleIO, now = Date.now()): Promise<AnalysisView> {
  if (job.status === "completed" || job.status === "failed") return jobView(job);

  const fail = async (error: string): Promise<AnalysisView> => {
    const e = error.slice(0, 1000);
    await io.update(job.id, { status: "failed", error: e });
    return jobView({ ...job, status: "failed", error: e });
  };
  const stalled = now - Date.parse(job.created_at.replace(" ", "T") + "Z") > STALL_MS;

  let outcome: PollOutcome;
  try {
    outcome = await io.poll(job.service_job_id);
  } catch {
    return jobView(job, "running");
  }

  if (outcome.status === "running") {
    if (stalled) return fail("Video analysis did not finish within 30 minutes. Try again.");
    return jobView(job, "running");
  }
  if (outcome.status === "failed") {
    return fail(outcome.detail || "Video analysis failed.");
  }

  const normalized = job.mode === "takes" ? (normalizeTakesResult(outcome.result) ?? outcome.result) : outcome.result;
  const serialized = typeof normalized === "string" ? normalized : JSON.stringify(normalized);
  let notesWritten: string | null = null;
  if (job.save_notes === 1) {
    const existing = await io.existingNotes(job.asset_id);
    notesWritten = formatAnalysisNotes(job.mode, normalized, existing);
    if (notesWritten) {
      await io.saveNotes(job.asset_id, notesWritten);
    }
  }

  await io.update(job.id, {
    status: "completed",
    result: serialized,
    notes_written: notesWritten,
  });
  return jobView({
    ...job,
    status: "completed",
    result: serialized,
    notes_written: notesWritten,
  });
}
