import { ClawnifyServicesError, type StagedFile, type VideoAsset } from "@clawnify/services";
import type { ExportFormat } from "../shared/export-format.ts";

export interface RenderAsset {
  id: string;
  key: string;
  content_type: string;
  size: number;
  /** The staged copy on the render service (stage/<token>/<uuid>.<ext>), if any. */
  service_key: string | null;
  service_key_expires_at: string | null;
}

interface RenderArgs {
  html: string;
  fps: number;
  assets: RenderAsset[];
  filename: string;
  format: ExportFormat;
}

/** What a render needs from the outside world. Real I/O in index.ts; fakes in tests. */
export interface RenderIO {
  /** Upload one asset from R2 to the render service; null when it is gone from R2. */
  stage(asset: RenderAsset): Promise<StagedFile | null>;
  /** Keep the staged copy's pointer, so the next export reuses it. */
  remember(id: string, staged: StagedFile | null): Promise<void>;
  /** The bytes of an asset the service cannot stage, or null when gone. */
  bytes(key: string): Promise<ArrayBuffer | null>;
  start(opts: { html: string; fps: 24 | 30 | 60; format: ExportFormat; filename: string; assets: VideoAsset[] }): Promise<string>;
}

// The types the render service stages (its POST /files). Everything else (an
// SVG, a font) is small and goes inline.
const STAGEABLE = new Set([
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp",
  "video/mp4", "video/webm", "video/quicktime",
  "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/ogg", "audio/flac",
]);
// A staged copy lives ~30 days. Re-stage one with less than a day left, so it
// cannot expire between this export and the render fetching it.
const FRESH_MS = 24 * 60 * 60 * 1000;
// A request out of the app is capped at 32 MiB, and base64 adds a third.
export const MAX_INLINE_BYTES = 20 * 1024 * 1024;

export function stageable(contentType: string): boolean {
  return STAGEABLE.has(contentType.split(";")[0].trim().toLowerCase());
}

// The render service takes at most this many assets in one job
// (MAX_ASSETS in apps/services/src/video.ts). Said here, before any upload is
// staged, so a video over it fails at once and in the user's words.
export const MAX_ASSETS = 20;

// What can be in a stored key: makeKey (uploads.ts) and the generated keys use
// these, and an older upload may add others.
const KEY_CHAR = /[a-zA-Z0-9._/-]/;

/**
 * Whether the HTML uses this asset: `assets/<key>` with the name ending where
 * the key does. `assets/a.mp4.bak` and `assets/renders/1.mp4` are not a use of
 * `a.mp4` or `renders/1`, but `assets/a.mp4?v=2`, `url(assets/a.mp4)` and
 * "see assets/a.mp4." are.
 * A key is matched as written, not through a character class, so a file whose
 * stored name holds something unusual is still found.
 */
export function usesAsset(html: string, key: string): boolean {
  const needle = `assets/${key}`;
  for (let i = html.indexOf(needle); i >= 0; i = html.indexOf(needle, i + 1)) {
    // A full stop after the name ends a sentence, not the file name: skip it
    // before looking, since leaving a used file out costs a video its clip and
    // sending an unused one costs an upload.
    let end = i + needle.length;
    while (html[end] === ".") end++;
    const next = html[end];
    if (next === undefined || !KEY_CHAR.test(next)) return true;
  }
  return false;
}

/** A staged copy that will still be there when the render fetches it. */
export function stagedSrc(a: RenderAsset, now: number): string | null {
  if (!a.service_key || !a.service_key_expires_at) return null;
  const expires = Date.parse(a.service_key_expires_at);
  return Number.isFinite(expires) && expires - now > FRESH_MS ? `file:${a.service_key}` : null;
}

function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Start rendering a composition to MP4 (or a transparent WebM or MOV) on the
 * managed Clawnify render service (services.clawnify.com/video/render,
 * HyperFrames in a container) and return the service's job id at once. The
 * render runs to the end on its own; poll it with getVideoRender (see exports.ts).
 *
 * Only the assets the HTML references are sent. Media goes staged: streamed
 * from the app's R2 to the service once, then fetched by the render container,
 * so a big clip is never held in memory or base64'd into the request (which a
 * Worker cannot send past 32 MiB). The staged copy's pointer is kept on the
 * asset and reused until it is about to expire. Anything the service cannot
 * stage goes inline.
 *
 * Throws with the service's error detail when it refuses the job.
 */
export async function startRender(io: RenderIO, args: RenderArgs, now = Date.now()): Promise<string> {
  const referenced = args.assets.filter((a) => usesAsset(args.html, a.key));
  if (referenced.length > MAX_ASSETS) {
    throw new Error(`This composition references ${referenced.length} files. An export supports up to ${MAX_ASSETS}.`);
  }
  const missing = (a: RenderAsset) => new Error(`Missing source file: ${a.key}. Upload it again and update the composition.`);

  const small = referenced.filter((a) => !stageable(a.content_type));
  if (small.reduce((sum, a) => sum + a.size, 0) > MAX_INLINE_BYTES) {
    const types = [...new Set(small.map((a) => a.content_type))].join(", ");
    throw new Error(
      `The files this video uses that cannot be staged (${types}) are over ${MAX_INLINE_BYTES / 1024 / 1024} MB together. Use smaller ones.`,
    );
  }
  const inline: VideoAsset[] = [];
  for (const a of small) {
    const bytes = await io.bytes(a.key);
    if (!bytes) throw missing(a);
    inline.push({ path: a.key, dataBase64: bytesToBase64(bytes) });
  }

  const media = referenced.filter((a) => stageable(a.content_type));
  // An upload gone from R2 fails the export by name: a render without it would
  // come out with a hole where the clip was. Its dead pointer is cleared first.
  async function upload(a: RenderAsset): Promise<VideoAsset> {
    const file = await io.stage(a);
    await io.remember(a.id, file);
    if (!file) throw missing(a);
    return { path: a.key, src: file.src };
  }
  // Path to asset, for the copies reused from an earlier export: only these can
  // have gone stale. One uploaded just now is never retried.
  const kept = new Map<string, RenderAsset>();
  let manifest = await Promise.all(media.map(async (a): Promise<VideoAsset> => {
    const src = stagedSrc(a, now);
    if (!src) return upload(a);
    kept.set(a.key, a);
    return { path: a.key, src };
  }));

  const opts = { html: args.html, fps: args.fps as 24 | 30 | 60, format: args.format, filename: args.filename };
  for (;;) {
    try {
      return await io.start({ ...opts, assets: [...manifest, ...inline] });
    } catch (err) {
      // A kept pointer the service no longer honours: the copy expired early, or
      // the org's token changed (copies belong to the token).
      if (!(err instanceof ClawnifyServicesError) || !kept.size) throw err;
      const gone = err.code === "staged_file_missing";
      if (!gone && err.code !== "forbidden_source") throw err;
      // The file the service names, if it is one in this manifest. A name that
      // is not (a contract that moved) is treated as no name, so every kept copy
      // is refreshed, as before names existed, and never a failure on every export.
      const said = err.body?.path;
      const named = typeof said === "string" && manifest.some((entry) => entry.path === said) ? said : null;
      if (named && !kept.has(named)) throw err;
      // The service names the first copy it cannot use: stage that one again, not
      // the whole manifest (a big clip is a big upload). A changed token outdates
      // every kept copy, so they all go. Each pass empties some of `kept`, so
      // this ends, with a second expired copy costing one more refusal, not a failure.
      const redo = new Map([...kept].filter(([path]) => !(gone && named) || path === named));
      for (const path of redo.keys()) kept.delete(path);
      manifest = await Promise.all(manifest.map((entry) => {
        const a = redo.get(entry.path);
        return a ? upload(a) : entry;
      }));
    }
  }
}
