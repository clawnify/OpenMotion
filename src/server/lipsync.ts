// Lip sync: a person's own recorded takes and a new voice clip, turned into a
// video of that person saying the new words. Everything but the mouth is real
// footage, so it looks like them in a way a photo animated from nothing can't.
//
// Two steps, both in the background:
//   1. editing  - Clawnify Services' /video/edit cuts the takes into one base
//                 track exactly as long as the voice (vertical, each take's own
//                 sound kept: the lip-sync model refuses a silent video).
//   2. syncing  - HeyGen's lip-sync model reshapes the mouth in that track to
//                 the voice, on the user's own account: at HeyGen directly
//                 (their HeyGen key) or through fal.ai (their fal key). Which
//                 one is the job's `provider`; the steps are the same.
// One row per job in lipsync_jobs. As with presenters, nothing runs on a clock:
// whoever looks at a job brings it up to date, and every step is safe to run
// twice.
//
// Never let a model loop or cut: a model left to fit a long voice to a short
// take either jumps back to frame one or drops the end of the sentence. We send
// a base track at least as long as the voice, or refuse before spending.
//
// Pure: the routes in index.ts hand in what talks to the services, the
// provider, storage and D1.

/** Where a lip sync runs: the user's HeyGen account, or their fal.ai account with HeyGen's model. */
export type LipsyncProvider = "heygen" | "fal";

export const PROVIDER_LABEL: Record<LipsyncProvider, string> = { heygen: "HeyGen", fal: "fal.ai" };

/** Whose account a job runs on and whose terms apply: say it wherever a lip sync is started. */
export const RUNS_ON: Record<LipsyncProvider, string> = {
  heygen: "Runs on your HeyGen account. HeyGen's terms apply to the video and voice you send.",
  fal: "Runs on your fal.ai account, with HeyGen's model; fal's and HeyGen's terms apply.",
};

/** A stored provider, read safely: rows from before HeyGen direct are fal. */
export function providerOf(job: Pick<LipsyncJob, "provider">): LipsyncProvider {
  return job.provider === "heygen" ? "heygen" : "fal";
}

/** Tried in this order when a request names no provider: HeyGen directly, with no one in between, then fal.ai. */
export const PROVIDER_ORDER = ["heygen", "fal"] as const satisfies readonly LipsyncProvider[];

/**
 * Whose account a lip sync runs on. Asked for: that provider, if it has a key.
 * Not asked: the first in PROVIDER_ORDER with a key. Otherwise which ones are
 * missing (the one asked for, or all of them).
 */
export async function chooseProvider(
  wanted: LipsyncProvider | undefined,
  keyOf: (provider: LipsyncProvider) => Promise<string | null>,
): Promise<{ provider: LipsyncProvider; key: string } | { missing: LipsyncProvider[] }> {
  for (const provider of wanted ? [wanted] : PROVIDER_ORDER) {
    const key = await keyOf(provider);
    if (key) return { provider, key };
  }
  return { missing: wanted ? [wanted] : [...PROVIDER_ORDER] };
}

/**
 * fal.ai's price for HeyGen lip sync (precision), per output second. From fal's model page, read 2026-12-01.
 * HeyGen direct has no published API price (its self-serve prices sit behind
 * the platform.heygen.com sign-in, checked 2026-12-23): its jobs are priced by
 * HeyGen's own estimate for the account (providers.ts estimateHeygenLipsync).
 */
export const USD_PER_SECOND = 0.1;

/** Seconds of footage added past the voice's end, so the base never runs short of it. */
export const TAIL_SECONDS = 0.3;
/** Seconds not used at a take's very end, where a recording usually stops mid-gesture. */
export const TAKE_END_MARGIN = 0.2;

export const DEFAULT_MAX_SECONDS = 60;
export const HARD_MAX_SECONDS = 300;

/** Past this, a job still in progress is reported failed instead of polled forever. */
export const STALL_MS = 2 * 60 * 60 * 1000;

/** A clip whose length differs from the voice's by more than this is flagged: words may be missing. */
export const LENGTH_TOLERANCE = 0.5;

export const OUTPUT = { width: 1080, height: 1920, fps: 30 } as const;

export function costUsd(seconds: number): number {
  return Math.round(Math.ceil(seconds) * USD_PER_SECOND * 100) / 100;
}

export interface Take {
  /** Media-library id, for messages. */
  id: string;
  name: string;
  /** Where the services read it: "file:stage/..." */
  src: string;
  duration: number;
}

export interface TakeSpec {
  id: string;
  name: string;
  /** Full length of the underlying media asset, in seconds. */
  duration: number;
  /** Offset into the asset in seconds (default 0). */
  trimStart?: number;
  /** Optional cap on how many seconds to use from this take. */
  maxDuration?: number;
}

export interface PlannedPiece {
  index: number;
  seconds: number;
  /** Non-zero start offset in seconds into the take asset. */
  trimStart?: number;
}

export interface BasePiece {
  take: Take;
  seconds: number;
}

/**
 * Which stretch of which take fills the base track: takes in the order given,
 * each from its trimStart (default 0) up to maxDuration (or all usable footage),
 * until the voice (plus a short tail) is covered. Joins are hard cuts between
 * takes. Returns why it can't be done instead, before anything is spent.
 */
export function planBase(takes: TakeSpec[], voiceSeconds: number):
  | { pieces: PlannedPiece[]; seconds: number }
  | { error: string } {
  const need = voiceSeconds + TAIL_SECONDS;
  const pieces: PlannedPiece[] = [];
  let have = 0;
  let totalAvailable = 0;

  for (let i = 0; i < takes.length; i++) {
    const t = takes[i];
    const start = t.trimStart ?? 0;
    const explicitTrim = t.trimStart !== undefined || t.maxDuration !== undefined;

    if (start < 0 || !Number.isFinite(start)) {
      return { error: `${t.name}: start must be a non-negative number. Nothing was spent.` };
    }
    if (explicitTrim && start >= t.duration - 1e-6) {
      return {
        error: `${t.name} runs ${t.duration.toFixed(1)} s, so start ${start.toFixed(1)} s is past its end. Nothing was spent.`,
      };
    }
    if (t.maxDuration !== undefined) {
      if (!Number.isFinite(t.maxDuration) || t.maxDuration < 0.5) {
        return { error: `${t.name}: duration must be at least 0.5 s. Nothing was spent.` };
      }
      if (start + t.maxDuration > t.duration + 1e-6) {
        return {
          error:
            `${t.name} runs ${t.duration.toFixed(1)} s, so start ${start.toFixed(1)} s + ` +
            `duration ${t.maxDuration.toFixed(1)} s runs past its end. Nothing was spent.`,
        };
      }
    }

    const usable =
      t.maxDuration !== undefined
        ? t.maxDuration
        : t.duration - TAKE_END_MARGIN - start;

    if (usable < 0.5) {
      if (explicitTrim) {
        return {
          error: `${t.name} leaves less than 0.5 s of usable footage from start ${start.toFixed(1)} s. Nothing was spent.`,
        };
      }
      continue;
    }

    totalAvailable += usable;
    if (have >= need - 1e-6) continue;
    const s = Math.min(usable, need - have);
    const piece: PlannedPiece = start > 0 ? { index: i, trimStart: round3(start), seconds: round3(s) } : { index: i, seconds: round3(s) };
    pieces.push(piece);
    have += s;
  }

  if (have < need - 1e-6) {
    return {
      error:
        `The voice runs ${voiceSeconds.toFixed(1)} s but the takes give ${totalAvailable.toFixed(1)} s of footage. ` +
        `Add a longer take or more takes, or split the script. Nothing was spent.`,
    };
  }
  return { pieces, seconds: round3(have) };
}

/** The /video/edit EDL for a planned base: vertical, cover-fitted, each take's own sound kept. */
export function baseEdl(takes: Take[], pieces: PlannedPiece[], anchorX: number) {
  return {
    version: 1 as const,
    output: { width: OUTPUT.width, height: OUTPUT.height, fps: OUTPUT.fps },
    main: {
      elements: pieces.map((p, i) => ({
        id: `take-${i + 1}`,
        type: "video" as const,
        src: takes[p.index].src,
        trimStart: p.trimStart ?? 0,
        duration: p.seconds,
        fit: "cover" as const,
        anchor: { x: anchorX, y: 0.5 },
        sourceAudio: true,
      })),
    },
  };
}

export interface LipsyncJob {
  id: string;
  name: string;
  status: "editing" | "syncing" | "completed" | "failed";
  provider: LipsyncProvider;
  /** JSON array of media-library ids, in the order used. */
  take_asset_ids: string;
  audio_asset_id: string;
  audio_seconds: number;
  estimated_cost_usd: number;
  /** 0 when the provider could not price the job ahead of time: estimated_cost_usd is then not a price. */
  estimated_cost_known: number;
  /** Where the services read the voice: "file:stage/..." */
  voice_src: string;
  edit_job_id: string;
  fal_request_id: string | null;
  fal_status_url: string | null;
  fal_response_url: string | null;
  heygen_lipsync_id: string | null;
  asset_id: string | null;
  error: string | null;
  /** Set on a finished clip whose length is off the voice's (words may be missing), or when the provider's copy could not be deleted. */
  warning: string | null;
  consent_by: string | null;
  consent_caller: string;
  consent_at: string;
  created_at: string;
  updated_at: string;
}

export type LipsyncView = LipsyncJob & { phase?: "queued" | "running" };

export class OutputGone extends Error {}

/** The provider's ids for a submitted job, as stored. */
export type Submitted = Partial<Pick<LipsyncJob, "fal_request_id" | "fal_status_url" | "fal_response_url" | "heygen_lipsync_id">>;

type Patch = Partial<Pick<LipsyncJob, "status" | "asset_id" | "error" | "warning">> & Submitted;

/**
 * What settle needs from the world. index.ts builds one per job, for the
 * job's provider: settle itself never knows which provider it talks to.
 */
export interface SettleIO {
  /** /video/edit job: still running, failed (why), or done (a link the provider can fetch). */
  edit(job: LipsyncJob): Promise<{ state: "running" } | { state: "failed"; error: string } | { state: "done"; url: string }>;
  /** A link the provider can fetch the voice from. */
  voiceUrl(job: LipsyncJob): Promise<string>;
  /** Start the lip sync; returns the provider's ids to store. Throws on a transient failure. */
  submit(videoUrl: string, audioUrl: string, job: LipsyncJob): Promise<Submitted>;
  status(job: LipsyncJob): Promise<"IN_QUEUE" | "IN_PROGRESS" | "COMPLETED">;
  result(job: LipsyncJob): Promise<{ videoUrl: string } | { error: string }>;
  /** Copy the finished video into the app's uploads under `key`; returns its bytes' size and length in seconds (null if unreadable). */
  keep(url: string, key: string): Promise<{ size: number; seconds: number | null }>;
  /**
   * Remove the provider's copy, after the clip is saved or the job failed.
   * Never fails the job: returns a note to record when the copy stays.
   */
  discard(job: LipsyncJob, outcome: "completed" | "failed"): Promise<string | void>;
  asset(key: string, size: number, job: LipsyncJob): Promise<string>;
  update(id: string, patch: Patch): Promise<void>;
}

export function lipsyncKey(falRequestId: string): string {
  return `lipsync/${falRequestId}.mp4`;
}

/** Where a finished clip is kept in the app's uploads. */
export function outputKey(job: LipsyncJob): string {
  return providerOf(job) === "heygen" ? lipsyncKey(`heygen-${job.heygen_lipsync_id}`) : lipsyncKey(job.fal_request_id!);
}

/** The library name of a finished clip. Says it is generated, wherever the file travels. */
export function lipsyncAssetName(name: string): string {
  return `${name} (AI generated).mp4`;
}

export async function settle(job: LipsyncJob, io: SettleIO, now = Date.now()): Promise<LipsyncView> {
  if (job.status === "completed" || job.status === "failed") return job;

  const fail = async (error: string): Promise<LipsyncView> => {
    const e = error.slice(0, 1000);
    await io.update(job.id, { status: "failed", error: e });
    return { ...job, status: "failed", error: e };
  };
  const stalled = now - Date.parse(job.created_at.replace(" ", "T") + "Z") > STALL_MS;

  if (job.status === "editing") {
    let edit;
    try {
      edit = await io.edit(job);
    } catch {
      return job; // the services could not be asked just now; look again later
    }
    if (edit.state === "failed") return fail(`Cutting the takes failed: ${edit.error}`);
    if (edit.state === "running") {
      if (stalled) return fail("Cutting the takes did not finish within 2 hours. Try again.");
      return { ...job, phase: "running" };
    }
    // The base is ready: hand it and the voice to the provider. Throws on a
    // transient failure, so the job stays editing and the next look submits.
    const submitted = await io.submit(edit.url, await io.voiceUrl(job), job);
    const patch = { status: "syncing" as const, ...submitted };
    await io.update(job.id, patch);
    return { ...job, ...patch, phase: "queued" };
  }

  // syncing
  const label = PROVIDER_LABEL[providerOf(job)];
  // A job that failed at the provider: drop the provider's copy too, and say
  // so if that did not work. The failure stands either way.
  const failSynced = async (error: string): Promise<LipsyncView> => {
    const failed = await fail(error);
    const note = await io.discard(job, "failed").catch(() => undefined);
    if (!note) return failed;
    await io.update(job.id, { warning: note });
    return { ...failed, warning: note };
  };
  let status;
  try {
    status = await io.status(job);
  } catch {
    return job;
  }
  if (status !== "COMPLETED") {
    if (stalled) return failSynced(`${label} did not finish within 2 hours. Try again.`);
    return { ...job, phase: status === "IN_PROGRESS" ? "running" : "queued" };
  }
  const out = await io.result(job);
  if ("error" in out) return failSynced(out.error);
  const key = outputKey(job);
  let kept;
  try {
    kept = await io.keep(out.videoUrl, key);
  } catch (err) {
    if (err instanceof OutputGone) return failSynced(`The video expired at ${label} before it was saved. Try again.`);
    throw err;
  }
  const lengthNote = lengthWarning(kept.seconds, job.audio_seconds);
  const assetId = await io.asset(key, kept.size, job);
  await io.update(job.id, { status: "completed", asset_id: assetId, warning: lengthNote });
  // Only once the clip is saved and the job says so: a copy deleted earlier
  // could not be fetched again if saving failed.
  const note = await io.discard(job, "completed").catch(() => undefined);
  const warning = note ? [lengthNote, note].filter(Boolean).join(" ") : lengthNote;
  if (note) await io.update(job.id, { warning });
  return { ...job, status: "completed", asset_id: assetId, warning };
}

/** Why a finished clip's length is suspect, or null. Unknown length is not a warning. */
export function lengthWarning(clipSeconds: number | null, voiceSeconds: number): string | null {
  if (clipSeconds === null) return null;
  if (Math.abs(clipSeconds - voiceSeconds) <= LENGTH_TOLERANCE) return null;
  return (
    `The clip runs ${clipSeconds.toFixed(1)} s but the voice ${voiceSeconds.toFixed(1)} s: ` +
    `words may be cut or the footage stretched. Watch it before using it.`
  );
}

/**
 * An MP4's length in seconds from its movie header ('mvhd'), or null. Reads
 * only the box, so it needs no decoder. Looks in the first and last 1 MB,
 * where muxers put the 'moov' box.
 */
export function mp4Seconds(head: Uint8Array, tail: Uint8Array = new Uint8Array()): number | null {
  for (const buf of [head, tail]) {
    for (let i = 4; i + 24 <= buf.length; i++) {
      if (buf[i] !== 0x6d || buf[i + 1] !== 0x76 || buf[i + 2] !== 0x68 || buf[i + 3] !== 0x64) continue; // "mvhd"
      const v = new DataView(buf.buffer, buf.byteOffset + i + 4);
      const version = v.getUint8(0);
      if (version === 1) {
        if (i + 4 + 32 > buf.length) continue;
        const scale = v.getUint32(20);
        const dur = Number(v.getBigUint64(24));
        if (scale > 0) return dur / scale;
      } else {
        const scale = v.getUint32(12);
        const dur = v.getUint32(16);
        if (scale > 0) return dur / scale;
      }
    }
  }
  return null;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
