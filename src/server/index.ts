import { Hono, type Context } from "hono";
import { initDB, query, get, run } from "./db";
import {
  initUploads,
  putUpload,
  getUpload,
  getUploadRange,
  getUploadBytes,
  getUploadBlob,
  deleteUpload,
  createMultipartUpload,
  uploadMultipartPart,
  completeMultipartUpload,
  abortMultipartUpload,
  makeKey,
} from "./uploads";
import {
  MAX_PARTS,
  PART_BYTES,
  PART_MAX_BYTES,
  inferMediaType,
  isSafeUploadKey,
} from "../shared/upload-plan";
import { startRender, type RenderAsset, type RenderIO } from "./render";
import { settle, type RenderJob, type SettleIO } from "./exports";
import { EXPORT_FORMATS, exportFormatOf } from "../shared/export-format";
import { graphicOriginOf, graphicStarterHtml, storedOrigin } from "../shared/graphic";
import { PLACEHOLDER_CSS, TEMPLATES, templateHtml, templateOf } from "../shared/templates";
import { compositionLength, withLength } from "../shared/length";
import { type Word, groupWords, parseWords } from "../shared/words";
import { lintComposition } from "./lint";
import { googleFontExists } from "./google-fonts";
import { EMPTY_BRAND, FONT_NAME, HEX, fontFamiliesIn, googleFontsHref, hasBrand, normalHex, type Brand } from "../shared/brand";
import { z } from "zod";
import { type ScreenDemoOptions, screenDemoHtml, screenDemoProblems, defaultSeconds, demoSpecOf, fitSeconds, minimumSeconds, replaceDemoSteps, withDemoSpec } from "../shared/screen-demo";
import { capturePage, outlinePage, getVideoRender, stageFile, startVideoRender, ClawnifyServicesError, type CaptureStep, type CapturedPage } from "@clawnify/services";
import { connect, type ConnectionsEnv, type CredentialBinding } from "@clawnify/connections";
import { caller, user } from "@clawnify/app";
import { audioDurationSeconds } from "./audio-duration";
import { measureAudio } from "./audio-measure";
import {
  ProviderError,
  composeMusic,
  deleteFalOutput,
  estimateHeygenLipsync,
  falResult,
  falStatus,
  isTransient,
  listVoices,
  soundEffect,
  speak,
  submitAurora,
  transcribe,
} from "./providers";
import {
  DEFAULT_MAX_SECONDS as LIPSYNC_DEFAULT_MAX_SECONDS,
  HARD_MAX_SECONDS as LIPSYNC_HARD_MAX_SECONDS,
  OutputGone as LipsyncOutputGone,
  PROVIDER_LABEL as LIPSYNC_PROVIDER_LABEL,
  PROVIDER_ORDER as LIPSYNC_PROVIDER_ORDER,
  RUNS_ON as LIPSYNC_RUNS_ON,
  TAIL_SECONDS as LIPSYNC_TAIL_SECONDS,
  baseEdl,
  chooseProvider as chooseLipsyncProvider,
  costUsd as lipsyncCostUsd,
  lipsyncAssetName,
  mp4Seconds,
  planBase,
  providerOf as lipsyncProviderOf,
  settle as settleLipsync,
  type LipsyncJob,
  type LipsyncProvider,
  type SettleIO as LipsyncIO,
  type Take,
} from "./lipsync";
import { providerSteps, type ProviderSteps } from "./lipsync-providers";
import {
  TAKES_PROMPT,
  TAKES_SCHEMA,
  jobView as analysisJobView,
  settle as settleAnalysis,
  type AnalysisJob,
  type AnalysisMode,
  type PollOutcome as AnalysisPollOutcome,
  type SettleIO as AnalysisIO,
} from "./analyze";
import {
  DEFAULT_MAX_SECONDS,
  HARD_MAX_SECONDS,
  IMAGE_TYPES,
  OutputGone,
  audioProblem,
  costUsd,
  dataUri,
  presenterAssetName,
  settle as settlePresenter,
  type PresenterJob,
  type SettleIO as PresenterIO,
} from "./presenters";

type Bindings = {
  DB: D1Database;
  UPLOADS: R2Bucket;
  // Injected into every WfP app at deploy time; authorizes managed services.
  CLAWNIFY_TOKEN?: string;
  // Override for local dev (defaults to https://services.clawnify.com).
  SERVICES_URL?: string;
  // On Clawnify: the credentials broker and the org, for the org's fal.ai,
  // ElevenLabs and HeyGen connections (clawnify.json app.credentials).
  CREDENTIALS?: CredentialBinding;
  CLAWNIFY_ORG_ID?: string;
  // Self-hosted: the providers' own keys, used only when no Clawnify
  // connection can be reached (see providerKey).
  FAL_KEY?: string;
  ELEVENLABS_API_KEY?: string;
  HEYGEN_API_KEY?: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.use("/api/*", async (c, next) => {
  initDB(c.env);
  initUploads(c.env.UPLOADS);
  await next();
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message || String(err) }, 500);
});

// ── Compositions ─────────────────────────────────────────────────────

interface Composition {
  id: string;
  name: string;
  description: string;
  html: string;
  fps: number;
  created_at: string;
  updated_at: string;
  /** R2 key of the frame shown behind a graphic in the preview (shared/graphic.ts). */
  guide_key: string | null;
  /** JSON {app, path, label}: where a graphic goes back to. */
  origin: string | null;
  /** The series it is in (see Series below), or null. */
  series_id: string | null;
  /** Its place in that series, 1 first; null sorts last. */
  position: number | null;
}

/** A composition as the API answers it: its origin read, its guide as a URL. */
function compOut(row: Composition) {
  const { guide_key, origin, ...rest } = row;
  return {
    ...rest,
    origin: storedOrigin(origin),
    guide_url: guide_key ? `/api/uploads/${encodeURIComponent(guide_key)}` : null,
  };
}

// Every video, last edited first. ?series_id=<id>: that series' videos in
// their order; ?series_id=none: the videos in no series.
app.get("/api/compositions", async (c) => {
  const series = c.req.query("series_id");
  const rows =
    series === undefined
      ? await query<Composition>("SELECT * FROM compositions ORDER BY updated_at DESC")
      : series === "none"
        ? await query<Composition>(`SELECT * FROM compositions WHERE ${NO_SERIES} ORDER BY updated_at DESC`)
        : await query<Composition>(`SELECT * FROM compositions WHERE series_id = ? ORDER BY ${SERIES_ORDER}`, [series]);
  return c.json(rows.map(compOut));
});

// One composition, with what HyperFrames' linter says about it (see lint.ts).
// The writes answer the same way, so whoever wrote it, the agent or the
// editor, learns in the same response what will render wrong.
async function withLint(row: Composition) {
  return { ...compOut(row), lint: await lintComposition(row.html, await loadBrand()) };
}

app.get("/api/compositions/:id", async (c) => {
  const row = await get<Composition>("SELECT * FROM compositions WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(await withLint(row));
});

// The frame of the shot a graphic goes over, sent inline. Shown behind the
// canvas in the preview only (shared/graphic.ts).
const GUIDE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const GUIDE_MAX_BYTES = 6 * 1024 * 1024;
const GUIDE_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
/** The frame rates the render service takes; a graphic for a 25 fps cut renders at the nearest, 24. */
const RENDER_FPS = [24, 30, 60];

// A video, or with `template` one that starts with its layout set and its
// places empty (shared/templates.ts), or with width/height/duration a graphic
// for another app's footage: a transparent canvas of that size, optionally
// with a guide frame and an origin to send it back to (shared/graphic.ts).
// OpenVideo calls this through the platform's app proxy. With `series_id` it
// goes last in that series, and starts from the series' template when the
// request brings no template, HTML or size of its own.
app.post("/api/compositions", async (c) => {
  const b = await c.req.json<
    Partial<Pick<Composition, "name" | "description" | "html" | "fps">> & {
      width?: number;
      height?: number;
      duration?: number;
      guide?: string;
      origin?: unknown;
      template?: string;
      series_id?: unknown;
    }
  >();
  const sized = b.width !== undefined || b.height !== undefined || b.duration !== undefined;
  let template = b.template === undefined ? undefined : templateOf(b.template);
  if (b.template !== undefined) {
    if (!template) return c.json({ error: `template must be one of: ${TEMPLATES.map((t) => t.id).join(", ")}` }, 400);
    if (b.html || sized) {
      return c.json({ error: "a template sets its own HTML and size: send template alone, then change the video it makes" }, 400);
    }
  }
  let series: Series | undefined;
  if (b.series_id !== undefined && b.series_id !== null) {
    if (typeof b.series_id !== "string") return c.json({ error: "series_id is the id of a series" }, 400);
    series = await get<Series>("SELECT * FROM series WHERE id = ?", [b.series_id]);
    if (!series) return c.json({ error: "series_id: no such series" }, 400);
    if (!template && !b.html && !sized && series.template) template = templateOf(series.template);
  }
  const name = b.name?.trim() || template?.name;
  if (!name) return c.json({ error: "name is required" }, 400);

  let origin = null;
  if (b.origin !== undefined) {
    origin = graphicOriginOf(b.origin);
    if (!origin) {
      return c.json({ error: "origin must be { app: <app slug>, path: </a page of that app>, label? }" }, 400);
    }
  }

  let html = template ? templateHtml(template, await loadBrand()) : (b.html ?? "");
  let fps = b.fps ?? 30;
  if (sized) {
    const ok = (n: unknown, min: number, max: number) => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
    if (!ok(b.width, 16, 4096) || !ok(b.height, 16, 4096) || !Number.isInteger(b.width) || !Number.isInteger(b.height)) {
      return c.json({ error: "width and height are whole pixels from 16 to 4096" }, 400);
    }
    if (!ok(b.duration, 0.1, 600)) return c.json({ error: "duration is seconds, from 0.1 to 600" }, 400);
    if (!b.html) html = graphicStarterHtml(b.width!, b.height!, b.duration!);
    fps = RENDER_FPS.reduce((best, f) => (Math.abs(f - fps) < Math.abs(best - fps) ? f : best), 30);
  }

  const id = crypto.randomUUID();
  let guideKey: string | null = null;
  if (b.guide !== undefined) {
    const m = typeof b.guide === "string" ? GUIDE.exec(b.guide) : null;
    if (!m) return c.json({ error: "guide must be a data:image/jpeg, png or webp;base64 URI" }, 400);
    // Refuse an oversized guide by its encoded length, before decoding it.
    if (m[2].length > Math.ceil(GUIDE_MAX_BYTES / 3) * 4) return c.json({ error: "guide can be at most 6 MB" }, 413);
    let decoded: string;
    try {
      decoded = atob(m[2]);
    } catch {
      return c.json({ error: "guide is not valid base64" }, 400);
    }
    const bytes = Uint8Array.from(decoded, (ch) => ch.charCodeAt(0));
    if (bytes.byteLength > GUIDE_MAX_BYTES) return c.json({ error: "guide can be at most 6 MB" }, 413);
    guideKey = `guides/${id}.${GUIDE_EXT[m[1]]}`;
    await putUpload(guideKey, bytes, m[1]);
  }

  // Its place is worked out in the same statement, so two videos made at once
  // never share one.
  await run(
    `INSERT INTO compositions (id, name, description, html, fps, guide_key, origin, series_id, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${series ? NEXT_POSITION : "NULL"})`,
    [
      id,
      name,
      b.description ?? "",
      html,
      fps,
      guideKey,
      origin ? JSON.stringify(origin) : null,
      series?.id ?? null,
      ...(series ? [series.id] : []),
    ],
  );
  const row = await get<Composition>("SELECT * FROM compositions WHERE id = ?", [id]);
  return c.json(row && (await withLint(row)), 201);
});

// A product demo in the style of a screen recording, built from one captured
// still per state of an app (see shared/screen-demo.ts). Steps name uploaded
// assets by key. With composition_id the stills are swapped into that video
// and the rest of it (layout, clips, look) is left as it is; without it, a
// new one is made.
const boxSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const sizeSchema = z.object({ width: z.number().int().min(16).max(4096), height: z.number().int().min(16).max(4096) });
const screenDemoSchema = z.object({
  composition_id: z.string().optional(),
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  steps: z.array(z.object({
    asset: z.string().min(1),
    seconds: z.number(),
    focus: boxSchema.optional(),
    click: boxSchema.optional(),
    drag: z.object({ from: boxSchema, to: boxSchema }).optional(),
    connect: z.object({ from: boxSchema, to: boxSchema }).optional(),
    type: z.object({ box: boxSchema, frames: z.array(z.string().min(1)).min(1).max(30) }).optional(),
  })).min(1).max(40),
  page: sizeSchema.optional(),
  frame: sizeSchema.optional(),
  background: z.string().max(300).optional(),
  accent: z.string().optional(),
  tilt: z.boolean().optional(),
  floating: z.boolean().optional(),
  fit: z.enum(["contain", "cover"]).optional(),
});

app.post("/api/compositions/screen-demo", async (c) => {
  const parsed = screenDemoSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "invalid screen demo", problems: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
  }
  const b = parsed.data;
  const existing = b.composition_id
    ? await get<Composition>("SELECT * FROM compositions WHERE id = ?", [b.composition_id])
    : null;
  if (b.composition_id && !existing) return c.json({ error: "Not found" }, 404);
  if (!existing && !b.name) return c.json({ error: "name is required" }, 400);

  const keys = new Set((await query<{ key: string }>("SELECT key FROM assets")).map((a) => a.key));
  const missing = b.steps.flatMap((s) => [s.asset, ...(s.type?.frames ?? [])]).filter((k) => !keys.has(k));
  if (missing.length) return c.json({ error: "unknown asset", problems: missing.map((k) => `no asset with key ${k}`) }, 400);

  const id = existing?.id ?? crypto.randomUUID();
  const opts = {
    id: `demo-${id.slice(0, 8)}`,
    steps: b.steps.map((s) => ({
      src: `assets/${s.asset}`,
      seconds: s.seconds,
      focus: s.focus,
      click: s.click,
      drag: s.drag,
      connect: s.connect,
      type: s.type && { box: s.type.box, frames: s.type.frames.map((k) => `assets/${k}`) },
    })),
    page: b.page,
    frame: b.frame,
    background: b.background,
    accent: b.accent,
    tilt: b.tilt,
    floating: b.floating,
    fit: b.fit,
  };
  const problems = screenDemoProblems(opts);
  if (problems.length) return c.json({ error: "invalid screen demo", problems }, 400);
  // Into an existing composition, only its stills change (as a refresh does).
  const replaced = existing ? replaceDemoSteps(existing.html, opts.steps, opts.page ?? { width: 1600, height: 900 }) : null;
  if (existing && !replaced) return c.json({ error: "this composition has no demo stills to replace" }, 400);
  const html = replaced ?? screenDemoHtml(opts);

  if (existing) {
    await run(
      `UPDATE compositions SET name = ?, description = ?, html = ?, updated_at = datetime('now') WHERE id = ?`,
      [b.name ?? existing.name, b.description ?? existing.description, html, id],
    );
  } else {
    await run(
      "INSERT INTO compositions (id, name, description, html, fps) VALUES (?, ?, ?, ?, ?)",
      [id, b.name, b.description ?? "", html, 30],
    );
  }
  const row = await get<Composition>("SELECT * FROM compositions WHERE id = ?", [id]);
  return c.json(row && (await withLint(row)), existing ? 200 : 201);
});

// ── Product demos from a link ────────────────────────────────────────
// The AI in the app plans a demo by looking at the page (outline: one
// screenshot and its visible controls after any steps so far), then makes it
// in one call: the capture service walks the page for real (capture.ts), the
// stills land in the media library and the composition is built with the
// screen-demo kit. The spec stays inside the composition, so the same call
// with only composition_id captures the demo again after the app changes.

const CAPTURE_OFF = { error: "Capture service not configured (missing CLAWNIFY_TOKEN). Captures run on deployed apps." };

const servicesEnv = (env: Bindings) => ({ CLAWNIFY_TOKEN: env.CLAWNIFY_TOKEN, CLAWNIFY_SERVICES_URL: env.SERVICES_URL });

/** A capture that failed: the spec's fault (400) or the service's (502). */
function captureFailed(c: { json: (b: unknown, s: 400 | 502) => Response }, err: unknown) {
  if (!(err instanceof ClawnifyServicesError)) throw err;
  const problems = (err.body?.problems as string[] | undefined) ?? undefined;
  return c.json({ error: err.message, ...(problems ? { problems } : {}) }, err.status === 422 ? 400 : 502);
}

app.post("/api/demos/outline", async (c) => {
  if (!c.env.CLAWNIFY_TOKEN) return c.json(CAPTURE_OFF, 503);
  const b = await c.req
    .json<{ url?: string; page?: { width: number; height: number }; wait_gone?: string; steps?: CaptureStep[]; allow_writes?: boolean }>()
    .catch(() => null);
  if (!b?.url) return c.json({ error: "url is required" }, 400);
  try {
    return c.json(
      await outlinePage(servicesEnv(c.env), { url: b.url, page: b.page, waitGone: b.wait_gone, steps: b.steps, allowWrites: b.allow_writes === true }),
    );
  } catch (err) {
    return captureFailed(c, err);
  }
});

// A layout names its clip by asset key; the app turns it into the clip's
// path and length (see /api/demos).
const position = z.string().regex(/^\d{1,3}% \d{1,3}%$/).optional();
const layoutSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("full") }),
  z.object({ kind: z.literal("split"), demo: z.enum(["top", "bottom"]), clip: z.string().min(1), seconds: z.number().positive().optional(), position }),
  z.object({
    kind: z.literal("pip"),
    clip: z.string().min(1),
    seconds: z.number().positive().optional(),
    corner: z.enum(["bottom-right", "bottom-left", "top-right", "top-left"]).optional(),
    position,
  }),
]);

const lookSchema = {
  layout: layoutSchema.optional(),
  frame: sizeSchema.optional(),
  floating: z.boolean().optional(),
  fit: z.enum(["contain", "cover"]).optional(),
  tilt: z.boolean().optional(),
  accent: z.string().optional(),
  background: z.string().max(300).optional(),
};
const demoSchema = z.object({
  composition_id: z.string().optional(),
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  url: z.string().optional(),
  page: sizeSchema.optional(),
  wait_gone: z.string().optional(),
  steps: z.array(z.record(z.unknown())).min(1).max(12).optional(),
  allow_writes: z.boolean().optional(),
  ...lookSchema,
});
// What a demo keeps to be captured again: the walk, never the look. Layout
// and look options shape a new demo once; after that the composition is the
// user's, and a refresh changes its stills only.
type DemoSpec = {
  url: string;
  page?: { width: number; height: number };
  wait_gone?: string;
  steps: Record<string, unknown>[];
  allow_writes?: boolean;
};

app.post("/api/demos", async (c) => {
  if (!c.env.CLAWNIFY_TOKEN) return c.json(CAPTURE_OFF, 503);
  const parsed = demoSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "invalid demo", problems: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
  }
  const b = parsed.data;
  const existing = b.composition_id
    ? await get<Composition>("SELECT * FROM compositions WHERE id = ?", [b.composition_id])
    : null;
  if (b.composition_id && !existing) return c.json({ error: "Not found" }, 404);
  if (!existing && !b.name) return c.json({ error: "name is required" }, 400);

  // A new spec, or the one this demo was made from (a re-capture).
  const before = existing ? (demoSpecOf(existing.html) as DemoSpec | null) : null;
  const spec: DemoSpec | null = b.url && b.steps
    ? { url: b.url, page: b.page, wait_gone: b.wait_gone, steps: b.steps, allow_writes: b.allow_writes }
    : before && { url: before.url, page: before.page, wait_gone: before.wait_gone, steps: before.steps, allow_writes: before.allow_writes };
  if (!spec) return c.json({ error: "url and steps are required, or the composition_id of a demo made here" }, 400);
  const look: z.infer<z.ZodObject<typeof lookSchema>> = Object.fromEntries(
    Object.entries(b).filter(([k, v]) => k in lookSchema && v !== undefined),
  );
  const notes: string[] = [];
  if (existing && Object.keys(look).length) {
    notes.push("Layout and look options shape a new demo only; this one kept its own. Change them in the editor.");
  }

  let captured: CapturedPage;
  try {
    captured = await capturePage(servicesEnv(c.env), {
      url: spec.url,
      page: spec.page,
      waitGone: spec.wait_gone,
      steps: spec.steps as CaptureStep[],
      allowWrites: spec.allow_writes === true,
    });
  } catch (err) {
    return captureFailed(c, err);
  }

  // Each still (and click motion video) into the media library, under keys
  // unique to this capture.
  const id = existing?.id ?? crypto.randomUUID();
  const prefix = `demo-${id.slice(0, 8)}-${lower8().slice(0, 6)}`;
  const keep = async (url: string, name: string, video?: { seconds: number }) => {
    const res = await fetch(url);
    if (!res.ok) throw new ClawnifyServicesError(`could not fetch a captured ${video ? "video" : "still"} (${res.status})`, { status: 502 });
    const data = await res.arrayBuffer();
    const type = video ? "video/mp4" : "image/png";
    const key = `${prefix}-${name}.${video ? "mp4" : "png"}`;
    await putUpload(key, data, type);
    await run("INSERT INTO assets (key, name, content_type, size, duration) VALUES (?, ?, ?, ?, ?)", [
      key,
      key,
      type,
      data.byteLength,
      video?.seconds ?? null,
    ]);
    return key;
  };
  const steps: ScreenDemoOptions["steps"] = [];
  try {
    for (const [i, s] of captured.steps.entries()) {
      const asked = spec.steps[i] as { seconds?: number };
      const frames = [];
      for (const [j, u] of (s.type?.frame_urls ?? []).entries()) frames.push(`assets/${await keep(u, `${i + 1}-typed-${j + 1}`)}`);
      steps.push({
        src: `assets/${await keep(s.image_url, String(i + 1))}`,
        seconds: asked.seconds ?? defaultSeconds(s, i === captured.steps.length - 1),
        focus: s.focus,
        click: s.click,
        drag: s.drag,
        connect: s.connect,
        type: s.type && { box: s.type.box, frames },
        motion: s.motion && s.click
          ? { src: `assets/${await keep(s.motion.video_url, `${i + 1}-motion`, s.motion)}`, seconds: s.motion.seconds }
          : undefined,
      });
    }
  } catch (err) {
    return captureFailed(c, err);
  }

  // A layout's clip (new demos only): an uploaded video, played for its own
  // length, and the steps spread over it unless the spec timed them itself.
  let layout: ScreenDemoOptions["layout"] = undefined;
  const l = existing ? undefined : look.layout;
  if (l && l.kind !== "full") {
    const asset = await get<Asset & { duration: number | null }>("SELECT * FROM assets WHERE key = ?", [l.clip]);
    if (!asset || !asset.content_type.startsWith("video/")) {
      return c.json({ error: "invalid demo", problems: [`layout.clip: no uploaded video with key ${l.clip}`] }, 400);
    }
    const seconds = l.seconds ?? asset.duration;
    if (!seconds) {
      return c.json({ error: "invalid demo", problems: ["layout.seconds: the clip's length is unknown; pass seconds"] }, 400);
    }
    layout = { ...l, clip: `assets/${l.clip}`, seconds };
    if (spec.steps.every((st) => (st as { seconds?: number }).seconds === undefined)) {
      const fitted = fitSeconds(steps.map((st) => st.seconds), steps.map((st) => minimumSeconds(st)), seconds);
      fitted.forEach((sec, i) => (steps[i].seconds = sec));
    }
  }

  const opts = { id: `demo-${id.slice(0, 8)}`, steps, page: captured.page, ...look, layout, spec };
  const problems = screenDemoProblems(opts);
  if (problems.length) return c.json({ error: "invalid screen demo", problems }, 400);
  let html: string;
  if (existing) {
    // A refresh: new stills in place, everything else as the user left it.
    const replaced = replaceDemoSteps(existing.html, steps, captured.page);
    if (!replaced) return c.json({ error: "this composition has no demo stills to replace" }, 400);
    html = withDemoSpec(replaced, spec);
  } else {
    html = screenDemoHtml(opts);
  }

  if (existing) {
    await run(
      `UPDATE compositions SET name = ?, description = ?, html = ?, updated_at = datetime('now') WHERE id = ?`,
      [b.name ?? existing.name, b.description ?? existing.description, html, id],
    );
    // The stills and videos of the capture this one replaces: only keys this
    // endpoint made for this composition (demo-<id8>-<run>-…), never an upload
    // of the user's that happens to be named demo-something.
    const ours = new RegExp(`assets/(demo-${id.slice(0, 8)}-[0-9a-f]{6}-[0-9a-z-]+\\.(?:png|mp4))`, "g");
    const old = new Set([...existing.html.matchAll(ours)].map((m) => m[1]));
    for (const key of old) {
      if (html.includes(`assets/${key}`)) continue;
      await run("DELETE FROM assets WHERE key = ?", [key]);
      await deleteUpload(key);
    }
  } else {
    await run("INSERT INTO compositions (id, name, description, html, fps) VALUES (?, ?, ?, ?, ?)", [
      id,
      b.name,
      b.description ?? "",
      html,
      30,
    ]);
  }
  const row = await get<Composition>("SELECT * FROM compositions WHERE id = ?", [id]);
  return c.json({ ...(row && (await withLint(row))), warnings: [...captured.warnings, ...notes] }, existing ? 200 : 201);
});

// Partial: what the body leaves out stays. `series_id` moves the video into a
// series (last, unless `position` says where) or, with null, out of it;
// `position` alone moves it within its series.
app.put("/api/compositions/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await get<Composition>("SELECT * FROM compositions WHERE id = ?", [id]);
  if (!existing) return c.json({ error: "Not found" }, 404);
  const b = await c.req.json<Partial<Composition>>();
  let seriesId = existing.series_id;
  let position: number | null | "last" = existing.position;
  if (b.series_id !== undefined && b.series_id !== existing.series_id) {
    if (b.series_id !== null && typeof b.series_id !== "string") {
      return c.json({ error: "series_id is the id of a series, or null for none" }, 400);
    }
    if (b.series_id !== null && !(await get("SELECT id FROM series WHERE id = ?", [b.series_id]))) {
      return c.json({ error: "series_id: no such series" }, 400);
    }
    seriesId = b.series_id;
    position = seriesId === null ? null : "last";
  }
  if (b.position !== undefined && b.position !== null) {
    if (!Number.isInteger(b.position) || b.position < 1) return c.json({ error: "position is a whole number from 1" }, 400);
    if (seriesId === null) return c.json({ error: "position is a place in a series, and this video is in none" }, 400);
    position = b.position;
  }
  await run(
    `UPDATE compositions SET name = ?, description = ?, html = ?, fps = ?, series_id = ?,
       position = ${position === "last" ? NEXT_POSITION : "?"}, updated_at = datetime('now') WHERE id = ?`,
    [
      b.name ?? existing.name,
      b.description ?? existing.description,
      b.html ?? existing.html,
      b.fps ?? existing.fps,
      seriesId,
      position === "last" ? seriesId : position,
      id,
    ],
  );
  const row = await get<Composition>("SELECT * FROM compositions WHERE id = ?", [id]);
  return c.json(row && (await withLint(row)));
});

app.delete("/api/compositions/:id", async (c) => {
  const row = await get<{ guide_key: string | null }>("SELECT guide_key FROM compositions WHERE id = ?", [c.req.param("id")]);
  await run("DELETE FROM compositions WHERE id = ?", [c.req.param("id")]);
  if (row?.guide_key) await deleteUpload(row.guide_key);
  return c.json({ ok: true });
});

// Serve the composition wrapped in a full HTML doc with a preview harness that
// scales it to fit and loops its GSAP timelines. Loaded by the editor iframe.
app.get("/api/compositions/:id/preview", async (c) => {
  const row = await get<Composition>("SELECT html, guide_key FROM compositions WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.text("Not found", 404);
  return c.html(previewDoc(row.html, row.guide_key ? `/api/uploads/${encodeURIComponent(row.guide_key)}` : null));
});

// ── Series ───────────────────────────────────────────────────────────
// A named set of videos on one subject, made to one format, in order. The
// agent reads one (notes, template, voice_id) before it writes each video in
// it, so the format is said once. A video holds the series' id and its place
// (compositions.series_id, position); deleting a series keeps its videos.

interface Series {
  id: string;
  name: string;
  /** The subject, in one line. */
  description: string;
  url: string | null;
  /** The format brief the agent follows for every video in the series. */
  notes: string;
  /** A TemplateId a new video in the series starts from. */
  template: string | null;
  /** The ElevenLabs voice for the series' voiceovers. */
  voice_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Videos in no series: none set, or one whose series is gone (a series
 *  deleted while a video was being added to it). */
const NO_SERIES = "NOT EXISTS (SELECT 1 FROM series s WHERE s.id = compositions.series_id)";
/** A series' videos in order: by position, unplaced last, then as they were made. */
const SERIES_ORDER = "position ASC NULLS LAST, created_at ASC, rowid ASC";
/** After the last video of the series named by its one parameter. */
const NEXT_POSITION = "(SELECT COALESCE(MAX(position), 0) + 1 FROM compositions WHERE series_id = ?)";

/** One line: trimmed, its runs of whitespace (a pasted line break) one space. */
const oneLine = (max: number) => z.string().transform((v) => v.trim().replace(/\s+/g, " ")).pipe(z.string().max(max));
/** Optional text: empty is null. */
const orNull = (s: z.ZodType<string>) => s.transform((v) => v || null).nullable();
const seriesBody = z
  .object({
    name: oneLine(120).pipe(z.string().min(1, "a series needs a name")),
    description: oneLine(300),
    // Shown as a link, so only a web address.
    url: orNull(oneLine(2000).refine((v) => !v || /^https?:\/\/\S+$/i.test(v), "a link starts with http:// or https://")),
    notes: z.string().trim().max(8000),
    template: z
      .string()
      .refine((v) => templateOf(v), `template must be one of: ${TEMPLATES.map((t) => t.id).join(", ")}`)
      .nullable(),
    voice_id: orNull(oneLine(100)),
  })
  .partial()
  .strict();

/** A series with its videos in order, each as GET /api/compositions shows it. */
async function seriesView(id: string) {
  const series = await get<Series>("SELECT * FROM series WHERE id = ?", [id]);
  if (!series) return null;
  const videos = await query<Composition>(`SELECT * FROM compositions WHERE series_id = ? ORDER BY ${SERIES_ORDER}`, [id]);
  return { ...series, video_count: videos.length, videos: videos.map(compOut) };
}

// Every series by name, with how many videos it holds. Light: no notes and no
// videos, which GET /api/series/:id has.
app.get("/api/series", async (c) => {
  const rows = await query<Omit<Series, "notes"> & { video_count: number }>(
    `SELECT s.id, s.name, s.description, s.url, s.template, s.voice_id, s.created_at, s.updated_at,
       (SELECT COUNT(*) FROM compositions c WHERE c.series_id = s.id) AS video_count
     FROM series s ORDER BY s.name COLLATE NOCASE, s.created_at`,
  );
  return c.json(rows);
});

app.get("/api/series/:id", async (c) => {
  const view = await seriesView(c.req.param("id"));
  return view ? c.json(view) : c.json({ error: "Not found" }, 404);
});

app.post("/api/series", async (c) => {
  const parsed = seriesBody.required({ name: true }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid series", problems: problems(parsed.error) }, 400);
  const b = parsed.data;
  const id = crypto.randomUUID();
  await run("INSERT INTO series (id, name, description, url, notes, template, voice_id) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    id,
    b.name,
    b.description ?? "",
    b.url ?? null,
    b.notes ?? "",
    b.template ?? null,
    b.voice_id ?? null,
  ]);
  return c.json(await seriesView(id), 201);
});

// Partial: what the body leaves out stays, null clears an optional field.
app.put("/api/series/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await get<Series>("SELECT * FROM series WHERE id = ?", [id]);
  if (!existing) return c.json({ error: "Not found" }, 404);
  const parsed = seriesBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid series", problems: problems(parsed.error) }, 400);
  const next = { ...existing, ...parsed.data };
  await run(
    `UPDATE series SET name = ?, description = ?, url = ?, notes = ?, template = ?, voice_id = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [next.name, next.description, next.url, next.notes, next.template, next.voice_id, id],
  );
  return c.json(await seriesView(id));
});

// The series' order in one call: `ids` lists every video in it once, first
// to last. One statement, so an order is never half applied.
app.put("/api/series/:id/order", async (c) => {
  const id = c.req.param("id");
  if (!(await get("SELECT id FROM series WHERE id = ?", [id]))) return c.json({ error: "Not found" }, 404);
  const parsed = z.object({ ids: z.array(z.string()).max(1000) }).strict().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid order", problems: problems(parsed.error) }, 400);
  const ids = parsed.data.ids;
  const inSeries = new Set((await query<{ id: string }>("SELECT id FROM compositions WHERE series_id = ?", [id])).map((r) => r.id));
  const wrong = [
    ...ids.filter((v, i) => ids.indexOf(v) !== i).map((v) => `${v} is listed twice`),
    ...ids.filter((v) => !inSeries.has(v)).map((v) => `${v} is not in this series`),
    ...[...inSeries].filter((v) => !ids.includes(v)).map((v) => `${v} is missing`),
  ];
  if (wrong.length) return c.json({ error: "ids must list every video in this series once", problems: wrong }, 400);
  await run("UPDATE compositions SET position = (SELECT key + 1 FROM json_each(?) WHERE value = compositions.id) WHERE series_id = ?", [
    JSON.stringify(ids),
    id,
  ]);
  return c.json(await seriesView(id));
});

// The videos stay, in no series. Cleared before the series goes, and in one
// transaction where D1 is bound (its batch); elsewhere one after the other,
// so a stop in between leaves an empty series to delete again.
app.delete("/api/series/:id", async (c) => {
  const id = c.req.param("id");
  const steps: [string, string[]][] = [
    ["UPDATE compositions SET series_id = NULL, position = NULL WHERE series_id = ?", [id]],
    ["DELETE FROM series WHERE id = ?", [id]],
  ];
  const db = c.env.DB;
  if (db) await db.batch(steps.map(([sql, params]) => db.prepare(sql).bind(...params)));
  else for (const [sql, params] of steps) await run(sql, params);
  return c.json({ ok: true });
});

// ── Brand ────────────────────────────────────────────────────────────
// One row or none (shared/brand.ts says what each field is for). The agent
// reads it before it writes a video, a new video starts in it, and the lint
// checks colours against it.

async function loadBrand(): Promise<Brand | null> {
  const row = await get<Brand>("SELECT * FROM brand WHERE id = 1");
  return row ? { ...EMPTY_BRAND, ...row } : null;
}

// The brand with its logo's asset, so whoever reads it can reference the
// logo as `assets/<key>` straight away. `set` is false while it says nothing.
async function brandView() {
  const brand = (await loadBrand()) ?? EMPTY_BRAND;
  const logo = brand.logo_asset_id
    ? await get<Asset>("SELECT id, key, name, content_type FROM assets WHERE id = ?", [brand.logo_asset_id])
    : null;
  return { ...brand, set: hasBrand(brand), logo };
}

app.get("/api/brand", async (c) => c.json(await brandView()));

const color = z
  .string()
  .transform(normalHex)
  .refine((v) => HEX.test(v), "a colour is #rrggbb")
  .nullable();
const font = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => FONT_NAME.test(v), "a font is a Google Fonts family name, e.g. Playfair Display")
  .nullable();
const brandBody = z
  .object({
    background: color,
    text: color,
    accent: color,
    secondary: color,
    heading_font: font,
    body_font: font,
    logo_asset_id: z.string().nullable(),
    notes: z.string().max(4000),
  })
  .partial()
  .strict();

// A brand font is checked against Google Fonts when it is typed: the renderer
// fetches it by its exact name and quietly falls back when the name is wrong
// ("inter", "Monsterrat"). When Google cannot be reached it is kept unchecked.
// Partial: what the body leaves out stays as it is, null clears a field.
app.put("/api/brand", async (c) => {
  const parsed = brandBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid brand", problems: problems(parsed.error) }, 400);
  const b = parsed.data;
  const warnings: string[] = [];
  for (const field of ["heading_font", "body_font"] as const) {
    const name = b[field];
    if (!name) continue;
    const known = await googleFontExists(name);
    if (known === false) {
      return c.json({ error: `${name} is not a Google Fonts family. Names are case sensitive: check it on fonts.google.com.` }, 400);
    }
    if (known === null) warnings.push(`Could not reach Google Fonts to check ${name}; kept as typed.`);
  }
  if (b.logo_asset_id) {
    const logo = await get<Asset>("SELECT content_type FROM assets WHERE id = ?", [b.logo_asset_id]);
    if (!logo) return c.json({ error: "logo_asset_id: no such asset" }, 400);
    if (!logo.content_type.startsWith("image/")) return c.json({ error: "logo_asset_id: the logo must be an image" }, 400);
  }
  const next = { ...((await loadBrand()) ?? EMPTY_BRAND), ...b };
  await run(
    `INSERT INTO brand (id, background, text, accent, secondary, heading_font, body_font, logo_asset_id, notes, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (id) DO UPDATE SET background = excluded.background, text = excluded.text, accent = excluded.accent,
       secondary = excluded.secondary, heading_font = excluded.heading_font, body_font = excluded.body_font,
       logo_asset_id = excluded.logo_asset_id, notes = excluded.notes, updated_at = excluded.updated_at`,
    [next.background, next.text, next.accent, next.secondary, next.heading_font, next.body_font, next.logo_asset_id, next.notes],
  );
  return c.json({ ...(await brandView()), ...(warnings.length ? { warnings } : {}) });
});

app.delete("/api/brand", async (c) => {
  await run("DELETE FROM brand WHERE id = 1");
  return c.json(await brandView());
});

// ── Assets (media library) ───────────────────────────────────────────

interface Asset {
  id: string;
  key: string;
  name: string;
  content_type: string;
  size: number;
  created_at: string;
  /** JSON word timings (shared/words.ts); null when the asset has none. */
  words?: string | null;
  /** Media length in seconds, probed at upload; null when unknown. */
  duration?: number | null;
  /** Free-text notes about the asset (e.g. visual/gesture cues, or "archive"). */
  notes?: string | null;
}

/** One asset as the API shows it: its words as a list. */
function assetOut<T extends Asset>(row: T) {
  return { ...row, words: parseWords(row.words) };
}

// The library. Word timings can run to thousands of words, so the list says
// how many there are and GET /api/assets/:id has them.
app.get("/api/assets", async (c) => {
  const rows = await query<Asset>("SELECT * FROM assets ORDER BY created_at DESC");
  return c.json(rows.map(({ words, ...row }) => ({ ...row, word_count: parseWords(words)?.length ?? null })));
});

// A multipart upload is parsed whole in memory, the file read again into a
// buffer: about twice its size, in an isolate that has 128 MB. Past this it is
// refused with a pointer to the raw upload below, which streams.
const MULTIPART_MAX_BYTES = 30 * 1024 * 1024;

// A sound is measured from its first MEASURE_BYTES only: the meter reads the
// first 60 s (audio-measure MAX_SECONDS), which is 11.5 MB of 48 kHz 16-bit
// stereo WAV and far less as MP3, and a long recording must not be held whole.
const MEASURE_BYTES = 24 * 1024 * 1024;

async function measureStored(key: string, size: number) {
  const head = await getUploadRange(key, 0, size > 0 ? Math.min(size, MEASURE_BYTES) : MEASURE_BYTES);
  if (!head) return null;
  return measureAudio(new Uint8Array(await new Response(head.data).arrayBuffer()));
}

/** An R2 key from an original file name, with a random suffix. Checking that a
 *  name is free and then writing it would race: a streamed upload runs for as
 *  long as the transfer, so two uploads of one name would both find it free and
 *  the second would overwrite the first's file. */
function uploadKey(filename: string): string {
  const key = makeKey(filename).slice(0, 200).replace(/[.-]+$/g, "") || "file";
  const dot = key.lastIndexOf(".");
  const suffix = lower8();
  return dot > 0 ? `${key.slice(0, dot)}-${suffix}${key.slice(dot)}` : `${key}-${suffix}`;
}

async function registerAsset(opts: {
  key: string;
  name: string;
  contentType: string;
  size: number;
  durRaw?: unknown;
}): Promise<Asset | undefined> {
  // Client-probed media length (seconds) — see schema note on assets.duration.
  const dur = Number(opts.durRaw);
  const duration = Number.isFinite(dur) && dur > 0 ? dur : null;

  // A sound is measured now, so an agent mixing it has its numbers at once.
  const measure = opts.contentType.startsWith("audio/") ? await measureStored(opts.key, opts.size) : undefined;

  const res = await run(
    `INSERT INTO assets (key, name, content_type, size, duration, loudness, peak_at, measured_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ${measure === undefined ? "NULL" : "datetime('now')"})`,
    [opts.key, opts.name, opts.contentType, opts.size, duration, measure?.loudness ?? null, measure?.peak_at ?? null],
  );
  return get<Asset>("SELECT * FROM assets WHERE rowid = ?", [res.lastInsertRowid]);
}

// Upload to the media library, two ways:
// - raw: the file is the body, `Content-Type` its type, `?name=` its file
//   name, `?duration=` its seconds. Streamed straight to storage, so any size
//   the platform passes. What the editor sends.
// - multipart: the file in the field `file` (and `duration`), what forms and
//   agents send. Up to MULTIPART_MAX_BYTES.
app.post("/api/assets", async (c) => {
  const type = c.req.header("Content-Type") || "";
  const length = Number(c.req.header("Content-Length"));
  let name: string;
  let contentType: string;
  let durRaw: unknown;
  let body: ReadableStream | ArrayBuffer;

  if (/^multipart\/form-data/i.test(type)) {
    if (length > MULTIPART_MAX_BYTES) {
      return c.json(
        {
          error: `A form upload can be at most ${MULTIPART_MAX_BYTES / 1024 / 1024} MB. Send the file itself as the body instead, with its Content-Type and ?name=<file name>.`,
        },
        413,
      );
    }
    const form = await c.req.parseBody();
    const file = form["file"];
    if (!file || typeof file === "string") return c.json({ error: "No file provided" }, 400);
    name = file.name || "file";
    contentType = file.type || "application/octet-stream";
    durRaw = form["duration"];
    body = await file.arrayBuffer();
  } else {
    name = c.req.query("name") || "";
    if (!name) return c.json({ error: "Name the file: ?name=<file name>" }, 400);
    // Storage takes a stream only when its length is known up front.
    if (!(length > 0)) return c.json({ error: "Send the file with a Content-Length" }, 411);
    const raw = c.req.raw.body;
    if (!raw) return c.json({ error: "No file provided" }, 400);
    contentType = type.split(";")[0].trim() || "application/octet-stream";
    durRaw = c.req.query("duration");
    body = raw;
  }

  const key = uploadKey(name);
  const size = await putUpload(key, body, contentType);
  const row = await registerAsset({ key, name, contentType, size, durRaw });
  return c.json(row, 201);
});

const startMultipartBody = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.string().optional(),
  size: z.number().int().positive().max(PART_BYTES * MAX_PARTS).optional(),
});

// Open a chunked R2 multipart upload for files larger than the edge Worker's
// single-request limit.
app.post("/api/assets/uploads", async (c) => {
  const parsed = startMultipartBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "name is required" }, 400);
  const { name, type } = parsed.data;
  const contentType = inferMediaType(name, type);
  const key = uploadKey(name);
  const created = await createMultipartUpload(key, contentType);
  return c.json({ key: created.key, upload_id: created.uploadId, part_size: PART_BYTES }, 201);
});

function isMissingUploadError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err);
  return /NoSuchUpload|multipart upload.*not found|does not exist/i.test(msg);
}

// Upload one part of an open R2 multipart upload.
app.put("/api/assets/uploads/:key/parts/:partNumber", async (c) => {
  const key = c.req.param("key");
  const uploadId = c.req.query("upload_id") || "";
  const partNumber = Number(c.req.param("partNumber"));
  if (!isSafeUploadKey(key) || !uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) {
    return c.json({ error: "Invalid upload key, upload_id, or part number" }, 400);
  }
  const length = Number(c.req.header("Content-Length"));
  if (!(length > 0)) return c.json({ error: "Send the part with a Content-Length" }, 411);
  if (length > PART_MAX_BYTES) return c.json({ error: "Part exceeds maximum chunk size" }, 413);
  const raw = c.req.raw.body;
  if (!raw) return c.json({ error: "No part data provided" }, 400);

  try {
    const part = await uploadMultipartPart(key, uploadId, partNumber, raw);
    return c.json({ part_number: part.partNumber, etag: part.etag });
  } catch (err) {
    if (isMissingUploadError(err)) return c.json({ error: "Upload session expired or not found" }, 404);
    throw err;
  }
});

const completeMultipartBody = z.object({
  upload_id: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  type: z.string().optional(),
  duration: z.number().finite().positive().nullable().optional(),
  parts: z
    .array(z.object({ part_number: z.number().int().min(1).max(MAX_PARTS), etag: z.string().min(1) }))
    .min(1)
    .max(MAX_PARTS),
});

// Finalize an R2 multipart upload and add the resulting object to the library.
app.post("/api/assets/uploads/:key/complete", async (c) => {
  const key = c.req.param("key");
  if (!isSafeUploadKey(key)) return c.json({ error: "Invalid upload key" }, 400);
  const parsed = completeMultipartBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "upload_id, name, and parts are required" }, 400);

  const { upload_id, name, type, duration, parts } = parsed.data;
  const deduped = new Map<number, string>();
  for (const p of parts) deduped.set(p.part_number, p.etag);
  const sortedParts = [...deduped.entries()]
    .sort(([a], [b]) => a - b)
    .map(([partNumber, etag]) => ({ partNumber, etag }));

  let size: number;
  try {
    size = await completeMultipartUpload(key, upload_id, sortedParts);
  } catch (err) {
    if (isMissingUploadError(err)) {
      const existing = await get<Asset>("SELECT * FROM assets WHERE key = ?", [key]);
      if (existing) return c.json(existing, 200);
      return c.json({ error: "Upload session expired or not found" }, 404);
    }
    throw err;
  }

  const contentType = inferMediaType(name, type);
  const row = await registerAsset({ key, name, contentType, size, durRaw: duration });
  return c.json(row, 201);
});

// Cancel an unfinished R2 multipart upload and discard any uploaded parts.
app.delete("/api/assets/uploads/:key", async (c) => {
  const key = c.req.param("key");
  const uploadId = c.req.query("upload_id") || "";
  if (!isSafeUploadKey(key) || !uploadId) return c.json({ error: "Invalid upload key or upload_id" }, 400);
  try {
    await abortMultipartUpload(key, uploadId);
  } catch (err) {
    if (!isMissingUploadError(err)) throw err;
  }
  return c.json({ ok: true });
});

// One asset. A sound from before the app measured sounds is measured on its
// first read here, once (measured_at), and keeps its numbers.
app.get("/api/assets/:id", async (c) => {
  const row = await get<Asset & { measured_at: string | null }>("SELECT * FROM assets WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.measured_at || !row.content_type.startsWith("audio/")) return c.json(assetOut(row));
  const measure = await measureStored(row.key, row.size);
  await run("UPDATE assets SET loudness = ?, peak_at = ?, measured_at = datetime('now') WHERE id = ?", [
    measure?.loudness ?? null,
    measure?.peak_at ?? null,
    row.id,
  ]);
  return c.json(assetOut((await get<Asset>("SELECT * FROM assets WHERE id = ?", [row.id]))!));
});

const assetPatchBody = z
  .object({
    duration: z.number().finite().positive().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();

// Backfill a probed duration onto a legacy asset, or update its free-text notes.
app.patch("/api/assets/:id", async (c) => {
  const parsed = assetPatchBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid asset update", problems: problems(parsed.error) }, 422);
  const b = parsed.data;
  const id = c.req.param("id");
  const existing = await get<Asset>("SELECT * FROM assets WHERE id = ?", [id]);
  if (!existing) return c.json({ error: "Not found" }, 404);
  if (b.duration !== undefined) {
    await run("UPDATE assets SET duration = ? WHERE id = ? AND duration IS NULL", [b.duration, id]);
  }
  if (b.notes !== undefined) {
    const trimmed = b.notes === null ? null : b.notes.trim() || null;
    await run("UPDATE assets SET notes = ? WHERE id = ?", [trimmed, id]);
  }
  return c.json(assetOut((await get<Asset>("SELECT * FROM assets WHERE id = ?", [id]))!));
});

app.delete("/api/assets/:id", async (c) => {
  const row = await get<Asset>("SELECT * FROM assets WHERE id = ?", [c.req.param("id")]);
  if (row) {
    await deleteUpload(row.key);
    await run("DELETE FROM assets WHERE id = ?", [row.id]);
    await run("UPDATE brand SET logo_asset_id = NULL WHERE logo_asset_id = ?", [row.id]);
  }
  return c.json({ ok: true });
});

// Serve any R2 object (uploaded media + rendered videos). Range-aware: media
// elements seek with byte ranges, and metadata probing of moov-at-end files
// is unusably slow without 206 responses. A key can hold a slash (exports
// are renders/<name>.mp4), and the preview rewrites assets/<key> to this path
// unencoded, so the key is the whole rest of the path.
app.get("/api/uploads/:key{.+}", async (c) => {
  const key = c.req.param("key");
  const range = c.req.header("Range");
  const m = range?.match(/^bytes=(\d+)-(\d*)$/);

  if (m) {
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : undefined;
    const obj = await getUploadRange(key, start, end !== undefined ? end - start + 1 : undefined);
    if (!obj) return c.json({ error: "Not found" }, 404);
    const last = end !== undefined ? Math.min(end, obj.size - 1) : obj.size - 1;
    return new Response(obj.data, {
      status: 206,
      headers: {
        "Content-Type": obj.contentType,
        "Content-Range": `bytes ${start}-${last}/${obj.size}`,
        "Content-Length": String(last - start + 1),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=31536000",
      },
    });
  }

  const obj = await getUpload(key);
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.data, {
    headers: {
      "Content-Type": obj.contentType,
      "Content-Length": String(obj.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000",
    },
  });
});

// ── Renders ──────────────────────────────────────────────────────────
// An export renders in the background on the managed render service: POST
// answers at once, and the job is finished by whoever looks at it next (the
// editor polling, an agent, the export list). See exports.ts.

function settleIO(env: Bindings): SettleIO {
  return {
    status: (id) => getVideoRender(servicesEnv(env), id),
    async keep(url, key, contentType) {
      const res = await fetch(url);
      if (!res.ok || !res.body) throw new Error(`could not fetch the finished render (${res.status})`);
      // R2 streams a body only when its length is known; a signed R2 link says it.
      const length = Number(res.headers.get("content-length"));
      if (length > 0) {
        await putUpload(key, res.body, contentType);
        return length;
      }
      const bytes = await res.arrayBuffer();
      await putUpload(key, bytes, contentType);
      return bytes.byteLength;
    },
    async asset(key, size, job) {
      // A finished composition is footage. Register it in the media library, so
      // it can be reused and, later, handed to OpenVideo as an editable clip.
      const comp = await get<{ name: string }>("SELECT name FROM compositions WHERE id = ?", [job.composition_id]);
      const format = EXPORT_FORMATS[exportFormatOf(job.format) ?? "mp4"];
      await run(
        "INSERT OR IGNORE INTO assets (id, key, name, content_type, size, duration) VALUES (?, ?, ?, ?, ?, ?)",
        [lower16(), key, `${comp?.name ?? "Export"}.${format.ext}`, format.mime, size, job.seconds],
      );
      const row = await get<{ id: string }>("SELECT id FROM assets WHERE key = ?", [key]);
      return row!.id;
    },
    async update(id, patch) {
      const cols = Object.keys(patch);
      await run(
        `UPDATE render_jobs SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`,
        [...cols.map((k) => patch[k as keyof typeof patch] ?? null), id],
      );
    },
  };
}

function renderIO(env: Bindings): RenderIO {
  return {
    async stage(asset) {
      const obj = await getUpload(asset.key);
      if (!obj) return null;
      // The R2 body goes on as a stream: never in memory, whatever its size.
      return stageFile(servicesEnv(env), obj.data, { contentType: asset.content_type, size: obj.size });
    },
    async remember(id, staged) {
      await run("UPDATE assets SET service_key = ?, service_key_expires_at = ? WHERE id = ?", [
        staged?.key ?? null,
        staged?.expires_at ?? null,
        id,
      ]);
    },
    bytes: getUploadBytes,
    async start(opts) {
      return (await startVideoRender(servicesEnv(env), opts)).job_id;
    },
  };
}

/** An export brought up to date, as stored (re-read when settling changed it). */
async function look(row: RenderJob, io: SettleIO) {
  const out = await settle(row, io);
  if (out.status === row.status) return out;
  return (await get<RenderJob>("SELECT * FROM render_jobs WHERE id = ?", [row.id])) ?? out;
}

// Newest first. ?composition_id narrows to one video; ?before=<id> pages back.
app.get("/api/renders", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 100);
  const where: string[] = [];
  const args: unknown[] = [];
  const comp = c.req.query("composition_id");
  if (comp) {
    where.push("composition_id = ?");
    args.push(comp);
  }
  const before = Number(c.req.query("before"));
  if (before > 0) {
    where.push("id < ?");
    args.push(before);
  }
  const rows = await query<RenderJob>(
    `SELECT * FROM render_jobs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
    [...args, limit],
  );
  const io = settleIO(c.env);
  return c.json(await Promise.all(rows.map((r) => look(r, io))));
});

app.get("/api/renders/:id", async (c) => {
  const row = await get<RenderJob>("SELECT * FROM render_jobs WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(await look(row, settleIO(c.env)));
});

// { composition_id, format? }: mp4 (the default), or webm / mov with alpha
// for a graphic to lay over footage (shared/export-format.ts).
app.post("/api/renders", async (c) => {
  const { composition_id, format: asked } = await c.req.json<{ composition_id: string; format?: string }>();
  const format = exportFormatOf(asked ?? "mp4");
  if (!format) return c.json({ error: `format must be one of ${Object.keys(EXPORT_FORMATS).join(", ")}` }, 400);
  const comp = await get<Composition>("SELECT * FROM compositions WHERE id = ?", [composition_id]);
  if (!comp) return c.json({ error: "Composition not found" }, 404);

  if (!c.env.CLAWNIFY_TOKEN) {
    return c.json(
      { error: "Render service not configured (missing CLAWNIFY_TOKEN). Renders run on deployed apps." },
      503,
    );
  }

  // Stated on the root, so the export is as long as the preview and the
  // timeline say (see shared/length.ts).
  const html = withLength(comp.html);
  const res = await run(
    "INSERT INTO render_jobs (composition_id, status, seconds, format) VALUES (?, 'rendering', ?, ?)",
    [composition_id, compositionLength(html), format],
  );
  const jobId = res.lastInsertRowid as number;

  try {
    const assets = await query<RenderAsset>(
      "SELECT id, key, content_type, size, service_key, service_key_expires_at FROM assets",
    );
    const serviceJobId = await startRender(renderIO(c.env), {
      html,
      fps: comp.fps,
      assets,
      filename: `${makeKey(comp.name)}.${EXPORT_FORMATS[format].ext}`,
      format,
    });
    await run("UPDATE render_jobs SET service_job_id = ? WHERE id = ?", [serviceJobId, jobId]);
  } catch (err) {
    // startRender already staged a stale copy again. A staged file the service
    // still cannot find is named, where its own message does not say which.
    const gone = err instanceof ClawnifyServicesError && err.code === "staged_file_missing" ? err.body?.path : undefined;
    const message = typeof gone === "string" && gone
      ? `The render service is missing its copy of ${gone}. Try exporting again.`
      : String(err instanceof Error ? err.message : err);
    await run(
      "UPDATE render_jobs SET status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ?",
      [message.slice(0, 1000), jobId],
    );
  }

  const job = await get<RenderJob>("SELECT * FROM render_jobs WHERE id = ?", [jobId]);
  return c.json(job, job?.status === "failed" ? 201 : 202);
});

// ── Voices, music, sound effects and presenters ──────────────────────
// Speech from a script, music and sound effects from a prompt (ElevenLabs),
// and a photo animated to speak a voice clip (fal.ai). All run on the user's
// own accounts. See presenters.ts.

const PROVIDER_NAMES = { falai: "fal.ai", elevenlabs: "ElevenLabs", heygen: "HeyGen" } as const;
const SELF_HOSTED_KEY = { falai: "FAL_KEY", elevenlabs: "ELEVENLABS_API_KEY", heygen: "HEYGEN_API_KEY" } as const;
type Service = keyof typeof PROVIDER_NAMES;

/**
 * The user's key for a provider. On Clawnify, the org's connection; nothing
 * else, so disconnecting it there turns the feature off. Self-hosted (no
 * Clawnify broker or token), the provider's own env var.
 */
async function providerKey(env: Bindings, service: Service): Promise<string | null> {
  const viaClawnify = await connect(service, env as unknown as ConnectionsEnv).token();
  if (viaClawnify || env.CREDENTIALS || env.CLAWNIFY_TOKEN) return viaClawnify;
  return env[SELF_HOSTED_KEY[service]] ?? null;
}

function notConnected(env: Bindings, service: Service) {
  const how =
    env.CREDENTIALS || env.CLAWNIFY_TOKEN
      ? `connect ${PROVIDER_NAMES[service]} under Integrations in Clawnify`
      : `set ${SELF_HOSTED_KEY[service]}`;
  return { error: `${PROVIDER_NAMES[service]} is not connected: ${how}.`, service };
}

function providerFailure(err: unknown) {
  if (err instanceof ProviderError) return { error: err.message, provider: err.provider };
  throw err;
}

// The voices in the user's ElevenLabs account. ?search, ?category
// (premade | cloned | generated | professional), ?page_token from the last page.
app.get("/api/voices", async (c) => {
  const key = await providerKey(c.env, "elevenlabs");
  if (!key) return c.json(notConnected(c.env, "elevenlabs"), 409);
  try {
    return c.json(
      await listVoices(key, {
        search: c.req.query("search") || undefined,
        category: c.req.query("category") || undefined,
        pageToken: c.req.query("page_token") || undefined,
        pageSize: Math.min(Math.max(Number(c.req.query("limit")) || 30, 1), 100),
      }),
    );
  } catch (err) {
    return c.json(providerFailure(err), 502);
  }
});

const speechBody = z
  .object({
    voice_id: z.string().min(1).max(100),
    script: z.string().min(1).max(10_000),
    /** ElevenLabs model; theirs (eleven_multilingual_v2) when omitted. */
    voice_model: z.string().min(1).max(100).optional(),
    /** ElevenLabs voice_settings, passed through: stability, similarity_boost, style, speed, ... */
    voice_settings: z.record(z.unknown()).optional(),
    /** Library name. Default: the script's first words. */
    name: z.string().min(1).max(200).optional(),
  })
  .strict();

// Script -> speech in one of the user's voices -> an MP3 in the media library.
// A voiceover on its own, or the voice of a presenter.
app.post("/api/speech", async (c) => {
  const parsed = speechBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid speech request", problems: problems(parsed.error) }, 422);
  const b = parsed.data;
  const key = await providerKey(c.env, "elevenlabs");
  if (!key) return c.json(notConnected(c.env, "elevenlabs"), 409);

  let speech: Awaited<ReturnType<typeof speak>>;
  try {
    speech = await speak(key, { voiceId: b.voice_id, text: b.script, modelId: b.voice_model, voiceSettings: b.voice_settings });
  } catch (err) {
    return c.json(providerFailure(err), 502);
  }
  const asset = await saveMp3(speech.audio, "voice", b.name ?? `Voiceover - ${firstWords(b.script)}`, speech.words);
  return c.json(asset && assetOut(asset), 201);
});

/** "Upbeat lo-fi beat, warm keys." -> "Upbeat lo-fi beat, warm keys" (a library name). */
function firstWords(text: string): string {
  return text.trim().split(/\s+/).slice(0, 6).join(" ").replace(/[.,;:!?]+$/, "");
}

/** A generated MP3 into the media library, with its length read from the file. */
async function saveMp3(audio: Uint8Array, folder: string, name: string, words?: Word[]): Promise<Asset | undefined> {
  const assetKey = `${folder}/${lower16()}.mp3`;
  await putUpload(assetKey, audio, "audio/mpeg");
  const id = lower16();
  const measure = await measureAudio(audio);
  await run(
    `INSERT INTO assets (id, key, name, content_type, size, duration, loudness, peak_at, measured_at, words)
     VALUES (?, ?, ?, 'audio/mpeg', ?, ?, ?, ?, datetime('now'), ?)`,
    [
      id,
      assetKey,
      `${name}.mp3`,
      audio.byteLength,
      audioDurationSeconds(audio),
      measure?.loudness ?? null,
      measure?.peak_at ?? null,
      words?.length ? JSON.stringify(words) : null,
    ],
  );
  return get<Asset>("SELECT * FROM assets WHERE id = ?", [id]);
}

/**
 * Make a generated MP3 and file it. The caller may stop waiting before the
 * provider is done (an agent's tool call has its own time limit); the work
 * then carries on for up to 30 s more (waitUntil), so a track already being
 * paid for still lands in the library instead of being cut off.
 */
async function generateMp3(c: Context, make: () => Promise<Uint8Array>, folder: string, name: string) {
  return keepRunning(c, make().then((audio) => saveMp3(audio, folder, name)));
}

/** Let paid provider work finish (up to 30 s more) when the caller stops waiting. */
function keepRunning<T>(c: Context, work: Promise<T>): Promise<T> {
  try {
    c.executionCtx.waitUntil(work.catch(() => undefined));
  } catch {
    // No ExecutionContext outside the Workers runtime: nothing to extend.
  }
  return work;
}

/**
 * The biggest file sent for transcription. The Worker holds it in memory to
 * send it (128 MB in all): 50 MB is most of an hour of voice MP3, or a few
 * minutes of 1080p video.
 */
const MAX_TRANSCRIBE_BYTES = 50 * 1024 * 1024;

const transcribeBody = z
  .object({
    /** ISO 639-1 or 639-3 ("en", "ita"). Detected when omitted. */
    language: z.string().min(2).max(3).optional(),
  })
  .strict();

// The words spoken in a recording or video, with their times (ElevenLabs
// speech to text), for captions. Speech made by POST /api/speech, and a
// presenter made from it, have them already. Replaces any the asset had; an
// empty list means nobody speaks in it.
app.post("/api/assets/:id/transcribe", async (c) => {
  const parsed = transcribeBody.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: "Invalid transcribe request", problems: problems(parsed.error) }, 422);
  const row = await get<Asset>("SELECT * FROM assets WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  if (!/^(audio|video)\//.test(row.content_type)) {
    return c.json({ error: `Only sound and video can be transcribed, not ${row.content_type}.` }, 422);
  }
  if (row.size > MAX_TRANSCRIBE_BYTES) {
    return c.json({ error: "The file is over 50 MB, too big to transcribe from the app. Upload the voice on its own as an MP3." }, 413);
  }
  const key = await providerKey(c.env, "elevenlabs");
  if (!key) return c.json(notConnected(c.env, "elevenlabs"), 409);
  const file = await getUploadBlob(row.key);
  if (!file) return c.json({ error: "The file is missing from storage." }, 404);

  let language: string | null;
  try {
    ({ language } = await keepRunning(
      c,
      transcribe(key, file, parsed.data.language).then(async (t) => {
        await run("UPDATE assets SET words = ? WHERE id = ?", [JSON.stringify(t.words), row.id]);
        return t;
      }),
    ));
  } catch (err) {
    return c.json(providerFailure(err), 502);
  }
  return c.json({ ...assetOut((await get<Asset>("SELECT * FROM assets WHERE id = ?", [row.id]))!), language });
});

// A voice's words as caption lines, timed for the video. ?max_words per line
// (1 to 12, default 4); ?offset = where the clip plays in the video, its
// data-start, added to every time.
app.get("/api/assets/:id/captions", async (c) => {
  const row = await get<Asset>("SELECT * FROM assets WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  const words = parseWords(row.words);
  if (!words) {
    return c.json({ error: "This asset has no word timings yet: POST /api/assets/:id/transcribe first.", asset_id: row.id }, 409);
  }
  const maxWords = Math.min(Math.max(Math.round(Number(c.req.query("max_words")) || 4), 1), 12);
  const offset = Number(c.req.query("offset")) || 0;
  return c.json({ asset_id: row.id, max_words: maxWords, offset, lines: groupWords(words, maxWords, offset) });
});

const musicBody = z
  .object({
    /** Genre, mood, instruments, tempo: "warm lo-fi beat, soft keys, 90 bpm". */
    prompt: z.string().min(1).max(4000),
    /** Length; set it to the video's. ElevenLabs makes 3 to 600 seconds. */
    seconds: z.number().min(3).max(600),
    /** No vocals (the default): a bed under a voiceover must not sing over it. */
    instrumental: z.boolean().default(true),
    /** ElevenLabs model; theirs (music_v1) when omitted. */
    music_model: z.string().min(1).max(100).optional(),
    name: z.string().min(1).max(200).optional(),
  })
  .strict();

// Prompt -> a piece of music of a set length -> an MP3 in the media library.
// The bed under a video. Answers when the track is done.
app.post("/api/music", async (c) => {
  const parsed = musicBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid music request", problems: problems(parsed.error) }, 422);
  const b = parsed.data;
  const key = await providerKey(c.env, "elevenlabs");
  if (!key) return c.json(notConnected(c.env, "elevenlabs"), 409);

  const make = () => composeMusic(key, { prompt: b.prompt, seconds: b.seconds, instrumental: b.instrumental, modelId: b.music_model });
  try {
    return c.json(await generateMp3(c, make, "music", b.name ?? `Music - ${firstWords(b.prompt)}`), 201);
  } catch (err) {
    return c.json(providerFailure(err), 502);
  }
});

const soundEffectBody = z
  .object({
    /** What it sounds like: "soft whoosh, left to right", "mouse click". */
    prompt: z.string().min(1).max(1000),
    /** 0.5 to 30 seconds; ElevenLabs picks a length when omitted. */
    seconds: z.number().min(0.5).max(30).optional(),
    /** Ends where it starts, to repeat seamlessly. */
    loop: z.boolean().optional(),
    /** 0 to 1: higher follows the prompt more literally (theirs is 0.3). */
    prompt_influence: z.number().min(0).max(1).optional(),
    name: z.string().min(1).max(200).optional(),
  })
  .strict();

// Prompt -> a sound effect -> an MP3 in the media library: a whoosh on a
// transition, a click on a tap, a riser before a reveal.
app.post("/api/sound-effects", async (c) => {
  const parsed = soundEffectBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid sound effect request", problems: problems(parsed.error) }, 422);
  const b = parsed.data;
  const key = await providerKey(c.env, "elevenlabs");
  if (!key) return c.json(notConnected(c.env, "elevenlabs"), 409);

  const make = () => soundEffect(key, { prompt: b.prompt, seconds: b.seconds, loop: b.loop, promptInfluence: b.prompt_influence });
  try {
    return c.json(await generateMp3(c, make, "sfx", b.name ?? `Sound - ${firstWords(b.prompt)}`), 201);
  } catch (err) {
    return c.json(providerFailure(err), 502);
  }
});

const presenterBody = z
  .object({
    /** The photo: a media-library image (PNG, JPEG or WebP). */
    image_asset_id: z.string().min(1),
    /** The voice: a media-library MP3 or WAV, e.g. from POST /api/speech. */
    audio_asset_id: z.string().min(1),
    /** How the person should come across: gestures, expression, energy. */
    video_prompt: z.string().min(1).max(2000).optional(),
    resolution: z.enum(["480p", "720p"]).default("480p"),
    /** Longest voice clip accepted, in seconds. Longer is refused before anything is spent. */
    max_seconds: z.number().int().min(1).max(HARD_MAX_SECONDS).default(DEFAULT_MAX_SECONDS),
    /** Confirms the person shown agreed to be animated. Recorded with the job. */
    consent: z.literal(true, { errorMap: () => ({ message: "must be true: the person shown agreed to be animated" }) }),
    name: z.string().min(1).max(200).optional(),
  })
  .strict();

/**
 * The photo and voice travel to fal.ai inside the request, as base64 in JSON:
 * roughly four copies in memory at once, so 8 MB stays well inside the app
 * Worker's 128 MB. A minute of 128 kbps MP3 is about 1 MB, a photo a few MB.
 */
const MAX_INLINE_BYTES = 8 * 1024 * 1024;

// Photo + voice clip -> a video of that person speaking, generated at fal.ai in
// the background. Answers 202 with the job; GET /api/presenters/:id finishes it.
app.post("/api/presenters", async (c) => {
  const parsed = presenterBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid presenter request", problems: problems(parsed.error) }, 422);
  const b = parsed.data;

  const image = await get<Asset>("SELECT * FROM assets WHERE id = ?", [b.image_asset_id]);
  if (!image) return c.json({ error: "image_asset_id: no such asset" }, 404);
  if (!IMAGE_TYPES.has(image.content_type)) {
    return c.json({ error: `The photo must be PNG, JPEG or WebP, not ${image.content_type}.` }, 422);
  }
  const audio = await get<Asset>("SELECT * FROM assets WHERE id = ?", [b.audio_asset_id]);
  if (!audio) return c.json({ error: "audio_asset_id: no such asset" }, 404);
  if (image.size + audio.size > MAX_INLINE_BYTES) {
    return c.json({ error: "The photo and voice clip together are over 8 MB. Use a smaller photo or a shorter clip." }, 413);
  }

  const key = await providerKey(c.env, "falai");
  if (!key) return c.json(notConnected(c.env, "falai"), 409);

  const [imageBytes, audioBytes] = await Promise.all([getUploadBytes(image.key), getUploadBytes(audio.key)]);
  if (!imageBytes || !audioBytes) return c.json({ error: "The photo or voice clip is missing from storage." }, 404);
  const voice = new Uint8Array(audioBytes);
  const seconds = audioDurationSeconds(voice);
  const problem = audioProblem(seconds, b.max_seconds, b.resolution);
  if (problem) return c.json({ error: problem, audio_seconds: seconds }, 422);

  let fal;
  try {
    fal = await submitAurora(key, {
      image: dataUri(new Uint8Array(imageBytes), image.content_type),
      audio: dataUri(voice, voice[0] === 0x52 ? "audio/wav" : "audio/mpeg"),
      prompt: b.video_prompt,
      resolution: b.resolution,
    });
  } catch (err) {
    return c.json(providerFailure(err), 502);
  }

  const id = crypto.randomUUID();
  const who = user(c);
  await run(
    `INSERT INTO presenter_jobs (id, name, image_asset_id, audio_asset_id, video_prompt, resolution, audio_seconds,
       estimated_cost_usd, fal_request_id, fal_status_url, fal_response_url, consent_by, consent_caller, consent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [
      id,
      b.name ?? image.name.replace(/\.[^.]+$/, ""),
      image.id,
      audio.id,
      b.video_prompt ?? null,
      b.resolution,
      seconds,
      costUsd(seconds!, b.resolution),
      fal.request_id,
      fal.status_url,
      fal.response_url,
      who?.email ?? null,
      caller(c),
    ],
  );
  return c.json(await get<PresenterJob>("SELECT * FROM presenter_jobs WHERE id = ?", [id]), 202);
});

function presenterIO(env: Bindings, falKey: string): PresenterIO {
  return {
    status: (job) => falStatus(falKey, job.fal_status_url),
    result: (job) => falResult(falKey, job.fal_response_url),
    async keep(url, key) {
      const res = await fetch(url);
      // A 4xx from fal's CDN means the file is gone (expired); waiting won't bring it back.
      if (!res.ok && !isTransient(res.status)) throw new OutputGone(`fal.ai answered ${res.status} for the video`);
      if (!res.ok || !res.body) throw new Error(`could not fetch the finished video from fal.ai (${res.status})`);
      const length = Number(res.headers.get("content-length"));
      if (length > 0) {
        await putUpload(key, res.body, "video/mp4");
        return length;
      }
      const bytes = await res.arrayBuffer();
      await putUpload(key, bytes, "video/mp4");
      return bytes.byteLength;
    },
    discard: (job) => deleteFalOutput(falKey, job.fal_request_id),
    async asset(key, size, job) {
      await run(
        // The presenter speaks the voice clip from its first frame, so the
        // clip's word timings are the video's.
        `INSERT OR IGNORE INTO assets (id, key, name, content_type, size, duration, words)
         VALUES (?, ?, ?, 'video/mp4', ?, ?, (SELECT words FROM assets WHERE id = ?))`,
        [lower16(), key, presenterAssetName(job.name), size, job.audio_seconds, job.audio_asset_id],
      );
      const row = await get<{ id: string }>("SELECT id FROM assets WHERE key = ?", [key]);
      return row!.id;
    },
    async update(id, patch) {
      const cols = Object.keys(patch);
      await run(
        `UPDATE presenter_jobs SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`,
        [...cols.map((k) => patch[k as keyof typeof patch] ?? null), id],
      );
    },
  };
}

/** A presenter brought up to date, as stored. Without a fal.ai key it is shown as it was. */
async function lookPresenter(row: PresenterJob, env: Bindings) {
  if (row.status !== "generating") return row;
  const key = await providerKey(env, "falai");
  if (!key) return row;
  let out;
  try {
    out = await settlePresenter(row, presenterIO(env, key));
  } catch (err) {
    // Copying the finished video failed this time. The job stays generating
    // and the next look tries again (fal keeps the output for an hour).
    console.error(err);
    return row;
  }
  if (out.status === row.status) return out;
  return (await get<PresenterJob>("SELECT * FROM presenter_jobs WHERE id = ?", [row.id])) ?? out;
}

// Newest first. ?before=<id of the last presenter on the page> pages back.
// created_at has one-second resolution, so the id breaks ties: no row is
// skipped or repeated when several start in the same second.
app.get("/api/presenters", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 100);
  const before = c.req.query("before");
  const after = before
    ? await get<{ created_at: string; id: string }>("SELECT created_at, id FROM presenter_jobs WHERE id = ?", [before])
    : null;
  if (before && !after) return c.json({ error: "before: no such presenter" }, 404);
  const rows = await query<PresenterJob>(
    `SELECT * FROM presenter_jobs ${after ? "WHERE created_at < ? OR (created_at = ? AND id < ?)" : ""}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    after ? [after.created_at, after.created_at, after.id, limit] : [limit],
  );
  return c.json(await Promise.all(rows.map((r) => lookPresenter(r, c.env))));
});

app.get("/api/presenters/:id", async (c) => {
  const row = await get<PresenterJob>("SELECT * FROM presenter_jobs WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(await lookPresenter(row, c.env));
});

// ── lip sync ─────────────────────────────────────────────────────────

const lipsyncTake = z
  .object({
    asset_id: z.string().min(1),
    /** Offset into the take in seconds (default 0). */
    start: z.number().finite().min(0).optional(),
    /** Maximum seconds to use from this take (default: all usable footage from start). */
    duration: z.number().finite().min(0.5).optional(),
  })
  .strict();

const lipsyncBody = z
  .object({
    /** The person's own recorded takes (media-library videos, with sound), used in this order. */
    take_asset_ids: z.array(z.string().min(1)).min(1).max(20).optional(),
    /** Takes with optional per-take start offset and duration trims (in seconds), used in this order. */
    takes: z.array(lipsyncTake).min(1).max(20).optional(),
    /** The new voice: a media-library MP3 or WAV, e.g. from POST /api/speech. */
    audio_asset_id: z.string().min(1),
    /** Which part of a wide take stays in the vertical frame: 0 left, 0.5 middle, 1 right. */
    anchor_x: z.number().min(0).max(1).default(0.5),
    /** Longest voice clip accepted, in seconds. Longer is refused before anything is spent. */
    max_seconds: z.number().int().min(1).max(LIPSYNC_HARD_MAX_SECONDS).default(LIPSYNC_DEFAULT_MAX_SECONDS),
    /** Confirms the person in the takes agreed to be lip-synced. Recorded with the job. */
    consent: z.literal(true, { errorMap: () => ({ message: "must be true: the person in the takes agreed to be lip-synced" }) }),
    name: z.string().min(1).max(200).optional(),
    /** Whose account it runs on: "heygen" (HeyGen directly) or "fal" (fal.ai, HeyGen's model). Default: HeyGen if connected, else fal.ai. */
    provider: z.enum(["heygen", "fal"]).optional(),
  })
  .strict()
  .refine((b) => Boolean(b.take_asset_ids) !== Boolean(b.takes), {
    message: "Provide either take_asset_ids or takes (not both).",
  });

/** The Clawnify connection behind each lip-sync provider. */
const LIPSYNC_SERVICE = { heygen: "heygen", fal: "falai" } as const satisfies Record<LipsyncProvider, Service>;

function lipsyncNotConnected(env: Bindings) {
  const how =
    env.CREDENTIALS || env.CLAWNIFY_TOKEN ? "connect HeyGen or fal.ai under Integrations in Clawnify" : "set HEYGEN_API_KEY or FAL_KEY";
  return { error: `Lip sync runs on your own HeyGen or fal.ai account, and neither is connected: ${how}.`, services: ["heygen", "falai"] };
}

/** Whose account a lip sync runs on (chooseProvider), or the 409 body naming what to connect. */
async function lipsyncProvider(
  env: Bindings,
  wanted?: LipsyncProvider,
): Promise<{ provider: LipsyncProvider; key: string } | { refusal: { error: string } }> {
  const chosen = await chooseLipsyncProvider(wanted, (p) => providerKey(env, LIPSYNC_SERVICE[p]));
  if ("provider" in chosen) return chosen;
  return { refusal: chosen.missing.length === 1 ? notConnected(env, LIPSYNC_SERVICE[chosen.missing[0]]) : lipsyncNotConnected(env) };
}

/**
 * What a lip sync costs at the provider, in dollars, or why that is unknown.
 * fal.ai bills the output (as long as the voice); HeyGen prices the video it
 * gets (the base track) and is asked. Throws ProviderError when HeyGen refuses.
 */
async function lipsyncEstimate(
  provider: LipsyncProvider,
  key: string,
  voiceSeconds: number,
  videoSeconds: number,
): Promise<{ usd: number } | { unknown: string }> {
  if (provider === "fal") return { usd: lipsyncCostUsd(voiceSeconds) };
  return estimateHeygenLipsync(key, videoSeconds);
}

/** A job as the API shows it: an unknown price is null, and it says whose account it runs on. */
function lipsyncView<T extends LipsyncJob>(job: T) {
  return {
    ...job,
    estimated_cost_usd: job.estimated_cost_known === 0 ? null : job.estimated_cost_usd,
    runs_on: LIPSYNC_RUNS_ON[lipsyncProviderOf(job)],
  };
}

/** A staged copy is reused while it has this long left; the edit reads it within minutes. */
const STAGE_REUSE_MS = 2 * 60 * 60 * 1000;

/**
 * An asset's staged copy at Clawnify Services ("file:stage/..."), uploaded
 * once and reused while it lasts (assets.service_key is the cache).
 */
async function stagedSrc(env: Bindings, asset: Asset): Promise<string> {
  const row = await get<{ service_key: string | null; service_key_expires_at: string | null }>(
    "SELECT service_key, service_key_expires_at FROM assets WHERE id = ?",
    [asset.id],
  );
  if (row?.service_key && row.service_key_expires_at && Date.parse(row.service_key_expires_at) - Date.now() > STAGE_REUSE_MS) {
    return `file:${row.service_key}`;
  }
  const file = await getUpload(asset.key);
  if (!file) throw new Error(`${asset.name} is missing from storage`);
  const staged = await stageFile(servicesEnv(env), file.data, { contentType: file.contentType, size: file.size });
  await run("UPDATE assets SET service_key = ?, service_key_expires_at = ? WHERE id = ?", [
    staged.key,
    staged.expires_at,
    asset.id,
  ]);
  return staged.src;
}

/** One call to Clawnify Services, for the routes the SDK has no function for. */
async function services<T>(env: Bindings, path: string, body?: unknown): Promise<T> {
  const base = (env.SERVICES_URL || "https://services.clawnify.com").replace(/\/+$/, "");
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${env.CLAWNIFY_TOKEN}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; detail?: string };
  if (!res.ok) throw new ClawnifyServicesError(`${json.error ?? res.status}: ${json.detail ?? ""}`.trim(), { status: res.status });
  return json;
}

// The person's own takes + a voice clip -> the takes saying the new words.
// Answers 202 with the job; GET /api/lipsync/:id finishes it.
app.post("/api/lipsync", async (c) => {
  const parsed = lipsyncBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid lip sync request", problems: problems(parsed.error) }, 422);
  const b = parsed.data;
  if (!c.env.CLAWNIFY_TOKEN) {
    return c.json({ error: "Lip sync needs Clawnify Services to cut the takes (missing CLAWNIFY_TOKEN). It runs on deployed apps." }, 503);
  }

  const requestedTakes: Array<{ asset_id: string; start?: number; duration?: number }> =
    b.takes ?? b.take_asset_ids!.map((asset_id) => ({ asset_id }));
  const assetCache = new Map<string, Asset>();
  const takes: Array<{ asset: Asset; start?: number; maxDuration?: number }> = [];
  for (const reqTake of requestedTakes) {
    let a = assetCache.get(reqTake.asset_id);
    if (!a) {
      const row = await get<Asset>("SELECT * FROM assets WHERE id = ?", [reqTake.asset_id]);
      if (!row) {
        const field = b.takes ? "takes" : "take_asset_ids";
        return c.json({ error: `${field}: no such asset ${reqTake.asset_id}` }, 404);
      }
      if (!row.content_type.startsWith("video/")) return c.json({ error: `${row.name} is not a video.` }, 422);
      if (!(Number(row.duration) > 0)) {
        return c.json({ error: `${row.name} has no known length. Upload it again from the editor, which measures it.` }, 422);
      }
      a = row;
      assetCache.set(reqTake.asset_id, row);
    }
    takes.push({ asset: a, start: reqTake.start, maxDuration: reqTake.duration });
  }
  const audio = await get<Asset>("SELECT * FROM assets WHERE id = ?", [b.audio_asset_id]);
  if (!audio) return c.json({ error: "audio_asset_id: no such asset" }, 404);
  const audioBytes = await getUploadBytes(audio.key);
  if (!audioBytes) return c.json({ error: "The voice clip is missing from storage." }, 404);
  const seconds = audioDurationSeconds(new Uint8Array(audioBytes));
  if (seconds === null) return c.json({ error: "The voice clip must be MP3 or WAV." }, 422);
  const chosen = await lipsyncProvider(c.env, b.provider);
  if ("refusal" in chosen) return c.json(chosen.refusal, 409);
  const { provider, key } = chosen;
  const label = LIPSYNC_PROVIDER_LABEL[provider];
  if (seconds > b.max_seconds) {
    let price;
    try {
      price = await lipsyncEstimate(provider, key, seconds, seconds + LIPSYNC_TAIL_SECONDS);
    } catch (err) {
      return c.json(providerFailure(err), 502);
    }
    return c.json(
      {
        error:
          `The voice clip runs ${Math.round(seconds)} s, over max_seconds (${b.max_seconds}); ` +
          ("usd" in price
            ? `it would cost about $${price.usd.toFixed(2)} at ${label}.`
            : `${label} gave no price for it ahead of time (${price.unknown}).`) +
          ` Raise max_seconds if that is intended.`,
        audio_seconds: seconds,
      },
      422,
    );
  }

  // Everything that can refuse does so before anything is spent.
  const plan = planBase(
    takes.map((t) => ({
      id: t.asset.id,
      name: t.asset.name,
      duration: Number(t.asset.duration),
      trimStart: t.start,
      maxDuration: t.maxDuration,
    })),
    seconds,
  );
  if ("error" in plan) return c.json({ error: plan.error, audio_seconds: seconds }, 422);
  // HeyGen is asked before anything is spent, which also checks its key.
  let estimate;
  try {
    estimate = await lipsyncEstimate(provider, key, seconds, plan.seconds);
  } catch (err) {
    return c.json(providerFailure(err), 502);
  }

  let edit: { job_id: string };
  let voiceSrc: string;
  try {
    const usedIds = [...new Set(plan.pieces.map((p) => takes[p.index].asset.id))];
    const srcsById = new Map<string, string>();
    for (const assetId of usedIds) srcsById.set(assetId, await stagedSrc(c.env, assetCache.get(assetId)!));
    voiceSrc = await stagedSrc(c.env, audio);
    const staged: Take[] = takes.map((t) => ({
      id: t.asset.id,
      name: t.asset.name,
      src: srcsById.get(t.asset.id) ?? "",
      duration: Number(t.asset.duration),
    }));
    edit = await services<{ job_id: string }>(c.env, "/video/edit", {
      edl: baseEdl(staged, plan.pieces, b.anchor_x),
      async: true,
      expires_in: 3600,
      filename: "lipsync-base.mp4",
    });
  } catch (err) {
    if (err instanceof ClawnifyServicesError) return c.json({ error: `Clawnify Services: ${err.message}` }, 502);
    throw err;
  }

  const id = crypto.randomUUID();
  const who = user(c);
  await run(
    `INSERT INTO lipsync_jobs (id, name, provider, take_asset_ids, audio_asset_id, audio_seconds, estimated_cost_usd,
       estimated_cost_known, voice_src, edit_job_id, consent_by, consent_caller, consent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [
      id,
      b.name ?? audio.name.replace(/\.[^.]+$/, ""),
      provider,
      JSON.stringify(plan.pieces.map((p) => takes[p.index].asset.id)),
      audio.id,
      seconds,
      "usd" in estimate ? estimate.usd : 0,
      "usd" in estimate ? 1 : 0,
      voiceSrc,
      edit.job_id,
      who?.email ?? null,
      caller(c),
    ],
  );
  return c.json(lipsyncView((await get<LipsyncJob>("SELECT * FROM lipsync_jobs WHERE id = ?", [id]))!), 202);
});

/** Up to this many bytes from each end of a finished clip are read for its length. */
const MP4_PROBE_BYTES = 1024 * 1024;

/**
 * What settle needs, for the job's provider. The cut, the copy into storage,
 * the library entry and the row are the same for both; submitting, polling and
 * cleaning up go to the provider, on the user's key (lipsync-providers.ts).
 */
function lipsyncIO(env: Bindings, provider: LipsyncProvider, apiKey: string): LipsyncIO {
  const label = LIPSYNC_PROVIDER_LABEL[provider];
  const common: Omit<LipsyncIO, keyof ProviderSteps> = {
    async edit(job) {
      const r = await services<{ status: string; url?: string; detail?: string; error?: string }>(
        env,
        `/video/edit/${encodeURIComponent(job.edit_job_id)}`,
      );
      if (r.status === "done" && r.url) return { state: "done", url: r.url };
      if (r.status === "failed") return { state: "failed", error: (r.detail ?? r.error ?? "unknown").slice(-500) };
      return { state: "running" };
    },
    async voiceUrl(job) {
      return (await services<{ url: string }>(env, "/files/presign", { src: job.voice_src, expires_in: 3600 })).url;
    },
    async keep(url, key) {
      const res = await fetch(url);
      // fal's link is the only one there is, so a refusal means the video is
      // gone. HeyGen's is a fresh presigned link on every look, so a refusal
      // is retried with the next one.
      if (!res.ok && !isTransient(res.status) && provider === "fal") throw new LipsyncOutputGone(`fal.ai answered ${res.status} for the video`);
      if (!res.ok || !res.body) throw new Error(`could not fetch the finished video from ${label} (${res.status})`);
      const length = Number(res.headers.get("content-length"));
      const size = length > 0 ? await putUpload(key, res.body, "video/mp4") : await putUpload(key, await res.arrayBuffer(), "video/mp4");
      const head = await getUploadRange(key, 0, Math.min(size, MP4_PROBE_BYTES));
      const tail = size > MP4_PROBE_BYTES ? await getUploadRange(key, size - MP4_PROBE_BYTES, MP4_PROBE_BYTES) : null;
      const bytes = async (r: typeof head) => (r ? new Uint8Array(await new Response(r.data).arrayBuffer()) : new Uint8Array());
      return { size, seconds: mp4Seconds(await bytes(head), await bytes(tail)) };
    },
    async asset(key, size, job) {
      // The clip speaks the voice from its first frame, so the voice's word
      // timings are the clip's (captions).
      await run(
        `INSERT OR IGNORE INTO assets (id, key, name, content_type, size, duration, words)
         VALUES (?, ?, ?, 'video/mp4', ?, ?, (SELECT words FROM assets WHERE id = ?))`,
        [lower16(), key, lipsyncAssetName(job.name), size, job.audio_seconds, job.audio_asset_id],
      );
      const row = await get<{ id: string }>("SELECT id FROM assets WHERE key = ?", [key]);
      return row!.id;
    },
    async update(id, patch) {
      const cols = Object.keys(patch);
      await run(
        `UPDATE lipsync_jobs SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`,
        [...cols.map((k) => patch[k as keyof typeof patch] ?? null), id],
      );
    },
  };

  return { ...common, ...providerSteps(provider, apiKey) };
}

/** A lip sync brought up to date, as stored. Without its provider's key it is shown as it was. */
async function lookLipsync(row: LipsyncJob, env: Bindings) {
  if (row.status === "completed" || row.status === "failed") return row;
  const provider = lipsyncProviderOf(row);
  const key = await providerKey(env, LIPSYNC_SERVICE[provider]);
  if (!key || !env.CLAWNIFY_TOKEN) return row;
  let out;
  try {
    out = await settleLipsync(row, lipsyncIO(env, provider, key));
  } catch (err) {
    // A step failed this time (submitting to the provider, copying the
    // result). The job keeps its status and the next look tries again.
    console.error(err);
    return row;
  }
  if (out.status === row.status && out.status !== "syncing") return out;
  const stored = await get<LipsyncJob>("SELECT * FROM lipsync_jobs WHERE id = ?", [row.id]);
  return stored ? { ...stored, ...("phase" in out ? { phase: out.phase } : {}) } : out;
}

// Newest first. ?before=<id of the last job on the page> pages back.
app.get("/api/lipsync", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 100);
  const before = c.req.query("before");
  const after = before
    ? await get<{ created_at: string; id: string }>("SELECT created_at, id FROM lipsync_jobs WHERE id = ?", [before])
    : null;
  if (before && !after) return c.json({ error: "before: no such lip sync" }, 404);
  const rows = await query<LipsyncJob>(
    `SELECT * FROM lipsync_jobs ${after ? "WHERE created_at < ? OR (created_at = ? AND id < ?)" : ""}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    after ? [after.created_at, after.created_at, after.id, limit] : [limit],
  );
  return c.json(await Promise.all(rows.map(async (r) => lipsyncView(await lookLipsync(r, c.env)))));
});

// Which accounts lip sync can run on: connected or not, whose terms apply to
// each, and which one a request without `provider` uses (null: none connected,
// and `connect` says how). With ?seconds=<voice length>, each connected one
// also says what a clip that long would cost there, so the user can be asked
// before anything is started.
app.get("/api/lipsync/providers", async (c) => {
  const raw = c.req.query("seconds");
  const seconds = raw === undefined ? null : Number(raw);
  if (seconds !== null && !(seconds > 0 && seconds <= LIPSYNC_HARD_MAX_SECONDS)) {
    return c.json({ error: `seconds must be a voice length over 0 and at most ${LIPSYNC_HARD_MAX_SECONDS}.` }, 422);
  }
  const providers = await Promise.all(
    LIPSYNC_PROVIDER_ORDER.map(async (id) => {
      const key = await providerKey(c.env, LIPSYNC_SERVICE[id]);
      const entry: Record<string, unknown> = { id, name: LIPSYNC_PROVIDER_LABEL[id], connected: Boolean(key), runs_on: LIPSYNC_RUNS_ON[id] };
      if (key && seconds !== null) {
        try {
          const price = await lipsyncEstimate(id, key, seconds, seconds + LIPSYNC_TAIL_SECONDS);
          entry.estimated_cost_usd = "usd" in price ? price.usd : null;
          if ("unknown" in price) entry.price_note = price.unknown;
        } catch (err) {
          entry.estimated_cost_usd = null;
          entry.price_note = err instanceof Error ? err.message : String(err);
        }
      }
      return entry;
    }),
  );
  const fallback = providers.find((p) => p.connected)?.id ?? null;
  return c.json({ providers, default: fallback, ...(fallback ? {} : { connect: lipsyncNotConnected(c.env).error }) });
});

app.get("/api/lipsync/:id", async (c) => {
  const row = await get<LipsyncJob>("SELECT * FROM lipsync_jobs WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(lipsyncView(await lookLipsync(row, c.env)));
});

// ── video analysis ───────────────────────────────────────────────────

const analyzeBody = z
  .object({
    mode: z.enum(["takes", "general"]).optional(),
    prompt: z.string().min(1).max(20_000).optional(),
    window: z
      .object({
        start: z.number().finite().min(0),
        end: z.number().finite().positive(),
      })
      .strict()
      .refine((w) => w.end > w.start, { message: "end must be greater than start" })
      .optional(),
    fps: z.number().finite().min(0.1).max(2).optional(),
    save_notes: z.boolean().optional(),
  })
  .strict();

function analysisIO(env: Bindings): AnalysisIO {
  return {
    async poll(serviceJobId): Promise<AnalysisPollOutcome> {
      const r = await services<{ status: string; result?: unknown; detail?: string; error?: string }>(
        env,
        `/video/analyze/${encodeURIComponent(serviceJobId)}`,
      );
      if (r.status === "done") return { status: "done", result: r.result };
      if (r.status === "failed") return { status: "failed", detail: r.detail ?? r.error ?? "Video analysis failed." };
      return { status: "running" };
    },
    async existingNotes(assetId) {
      const row = await get<{ notes: string | null }>("SELECT notes FROM assets WHERE id = ?", [assetId]);
      return row?.notes ?? null;
    },
    async saveNotes(assetId, notes) {
      await run("UPDATE assets SET notes = ? WHERE id = ?", [notes, assetId]);
    },
    async update(id, patch) {
      const sets: string[] = [];
      const args: unknown[] = [];
      for (const [k, v] of Object.entries(patch)) {
        sets.push(`${k} = ?`);
        args.push(v);
      }
      if (!sets.length) return;
      args.push(id);
      await run(`UPDATE analysis_jobs SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`, args);
    },
  };
}

async function lookAnalysis(row: AnalysisJob, env: Bindings) {
  if (row.status === "completed" || row.status === "failed") return analysisJobView(row);
  if (!env.CLAWNIFY_TOKEN) return analysisJobView(row);
  let out;
  try {
    out = await settleAnalysis(row, analysisIO(env));
  } catch (err) {
    console.error(err);
    return analysisJobView(row, "running");
  }
  if (out.status === row.status) return out;
  const stored = await get<AnalysisJob>("SELECT * FROM analysis_jobs WHERE id = ?", [row.id]);
  return stored ? analysisJobView(stored) : out;
}

// Watch a video asset visually via Clawnify Services (/video/analyze).
// Default mode "takes" indexes gestures, expressions, framing, and motion energy
// and writes a compact beat map into assets.notes (preserving leading [tags]).
app.post("/api/assets/:id/analyze", async (c) => {
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = analyzeBody.safeParse(rawBody ?? {});
  if (!parsed.success) return c.json({ error: "Invalid analysis request", problems: problems(parsed.error) }, 422);
  const b = parsed.data;
  if (!c.env.CLAWNIFY_TOKEN) {
    return c.json({ error: "Video analysis needs Clawnify Services (missing CLAWNIFY_TOKEN). It runs on deployed apps." }, 503);
  }

  const asset = await get<Asset>("SELECT * FROM assets WHERE id = ?", [c.req.param("id")]);
  if (!asset) return c.json({ error: "Not found" }, 404);
  if (!asset.content_type.startsWith("video/")) return c.json({ error: `${asset.name} is not a video.` }, 422);
  if (!(Number(asset.duration) > 0)) {
    return c.json({ error: `${asset.name} has no known length. Upload it again from the editor, which measures it.` }, 422);
  }

  const mode: AnalysisMode = b.mode ?? (b.prompt ? "general" : "takes");
  if (mode === "general" && !b.prompt) {
    return c.json({ error: "prompt is required when mode is 'general'" }, 422);
  }
  const prompt = mode === "takes" ? (b.prompt ? `${TAKES_PROMPT}\n\nExtra focus: ${b.prompt}` : TAKES_PROMPT) : b.prompt!;
  const saveNotes = b.save_notes ?? mode === "takes";

  const startRemote = async (src: string) =>
    services<{ job_id: string; status: string }>(c.env, "/video/analyze", {
      source: src,
      duration: Number(asset.duration),
      prompt,
      ...(mode === "takes" ? { schema: TAKES_SCHEMA } : {}),
      ...(b.window ? { window: b.window } : {}),
      ...(b.fps !== undefined ? { fps: b.fps } : { fps: 1 }),
    });

  let remote: { job_id: string; status: string };
  try {
    const src = await stagedSrc(c.env, asset);
    try {
      remote = await startRemote(src);
    } catch (err) {
      // Staged copy expired early at the service: clear cached pointer and re-stage once.
      if (err instanceof ClawnifyServicesError && err.status === 404) {
        await run("UPDATE assets SET service_key = NULL, service_key_expires_at = NULL WHERE id = ?", [asset.id]);
        const freshSrc = await stagedSrc(c.env, asset);
        remote = await startRemote(freshSrc);
      } else {
        throw err;
      }
    }
  } catch (err) {
    if (err instanceof ClawnifyServicesError) {
      const status = err.status === 402 || err.status === 413 || err.status === 422 ? err.status : 502;
      return c.json({ error: `Clawnify Services: ${err.message}` }, status);
    }
    throw err;
  }

  const id = crypto.randomUUID();
  await run(
    `INSERT INTO analysis_jobs (id, asset_id, mode, prompt, save_notes, service_job_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, asset.id, mode, prompt, saveNotes ? 1 : 0, remote.job_id],
  );
  const created = await get<AnalysisJob>("SELECT * FROM analysis_jobs WHERE id = ?", [id]);
  return c.json(created ? analysisJobView(created, "running") : { id, status: "analyzing" }, 202);
});

app.get("/api/analyses", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 100);
  const assetId = c.req.query("asset_id");
  const rows = assetId
    ? await query<AnalysisJob>(
        "SELECT * FROM analysis_jobs WHERE asset_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
        [assetId, limit],
      )
    : await query<AnalysisJob>("SELECT * FROM analysis_jobs ORDER BY created_at DESC, id DESC LIMIT ?", [limit]);
  return c.json(await Promise.all(rows.map((r) => lookAnalysis(r, c.env))));
});

app.get("/api/analyses/:id", async (c) => {
  const row = await get<AnalysisJob>("SELECT * FROM analysis_jobs WHERE id = ?", [c.req.param("id")]);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(await lookAnalysis(row, c.env));
});

function problems(error: z.ZodError): string[] {
  return error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
}

// ── helpers ──────────────────────────────────────────────────────────

function lower16(): string {
  return lower8() + lower8();
}

function lower8(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * `guideUrl`: a graphic's guide frame (shared/graphic.ts), drawn behind the
 * canvas at its size. It sits outside the composition, so a render never
 * includes it.
 *
 * The empty places of a template (shared/templates.ts) are drawn here too, by
 * a style in the head: an empty `data-placeholder` element is all the document
 * holds, so a render shows nothing there.
 */
function previewDoc(html: string, guideUrl: string | null = null): string {
  // Master-clock harness: one playhead drives every GSAP timeline so the editor's
  // timeline view stays in sync. Talks to the parent via postMessage:
  //   parent → iframe: { target:'hf-preview', type:'seek'|'play'|'pause', t }
  //   iframe → parent: { source:'hf-preview', type:'time'|'meta', t, duration }
  const harness = `
    window.__timelines = window.__timelines || {};
    // ?start / ?end define a loop window (a selected clip's span); ?play=1 autoplays.
    // Default (no params) is paused on the whole composition.
    var params = new URLSearchParams(location.search);
    var startAt = parseFloat(params.get('start') || '0') || 0;
    var endParam = parseFloat(params.get('end') || '');
    var seekParam = parseFloat(params.get('seek') || '');
    var loopStart = startAt, loopEnd = isFinite(endParam) ? endParam : Infinity;
    var tls = [], clips = [], playhead = startAt, playing = params.get('play') === '1', duration = 5, last = 0;
    // The render length, worked out on the server by the same rule the render
    // uses (shared/length.ts). null: neither the root nor any clip says, so the
    // timelines decide here exactly as they do in the renderer.
    var fixedLength = ${JSON.stringify(compositionLength(html))};
    addEventListener('message', function (e) {
      var m = e.data || {};
      if (m.target !== 'hf-preview') return;
      if (m.type === 'seek') { playing = false; playhead = Math.max(0, Math.min(m.t, duration)); }
      else if (m.type === 'play') { playing = true; }
      else if (m.type === 'pause') { playing = false; }
      else if (m.type === 'window') {
        loopStart = Math.max(0, m.start || 0);
        loopEnd = (m.end == null) ? duration : Math.min(m.end, duration);
        if (loopStart >= loopEnd) loopStart = 0;
        // Do NOT move the playhead — selecting a clip you can already see
        // shouldn't jump the time. (Reload restores time via a 'seek' message.)
      }
    });
    // Scale the stage now, not on load: load waits for every image and video,
    // and until the fit the composition paints at full size, cropped. The head
    // style keeps it hidden until this runs; removing it (rather than writing
    // an inline opacity) leaves the composition's own styles untouched.
    (function () {
      var root = document.querySelector('[data-composition-id]');
      if (!root) return;
      var w = +(root.dataset.width || 1920), h = +(root.dataset.height || 1080);
      root.style.width = w + 'px'; root.style.height = h + 'px';
      root.style.position = 'relative'; root.style.transformOrigin = 'top left';
      var guide = document.getElementById('om-guide');
      if (guide) { guide.style.width = w + 'px'; guide.style.height = h + 'px'; }
      var fit = function () {
        var s = Math.min(innerWidth / w, innerHeight / h);
        var tx = (innerWidth - w * s) / 2, ty = (innerHeight - h * s) / 2;
        root.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + s + ')';
        if (guide) guide.style.transform = root.style.transform;
      };
      fit(); addEventListener('resize', fit);
      var hold = document.getElementById('om-unfitted'); if (hold) hold.remove();
    })();
    addEventListener('load', function () {
      // An <audio> clip plays at its data-volume, as in the render (a browser
      // stops at 1, so a boost plays at full). Set before the timelines
      // render their start, so a tween on the clip's volume wins.
      document.querySelectorAll('audio.clip[data-volume]').forEach(function (el) {
        var gain = parseFloat(el.getAttribute('data-volume'));
        if (isFinite(gain)) el.volume = Math.max(0, Math.min(1, gain));
      });
      tls = Object.values(window.__timelines || {});
      tls.forEach(function (tl) { try { tl.pause(0); } catch (e) {} });
      var tlMax = tls.reduce(function (a, tl) { try { return Math.max(a, tl.duration()); } catch (e) { return a; } }, 0);
      duration = fixedLength != null ? fixedLength : Math.max(tlMax, 0.1);
      if (!isFinite(loopEnd) || loopEnd > duration) loopEnd = duration;
      if (loopStart >= loopEnd) loopStart = 0;
      playhead = isFinite(seekParam) ? Math.max(loopStart, Math.min(seekParam, loopEnd)) : loopStart;
      // Click a clip in the preview to select it for editing.
      document.querySelectorAll('.clip').forEach(function (el, i) {
        el.style.cursor = 'pointer';
        el.addEventListener('click', function (ev) {
          ev.stopPropagation();
          parent.postMessage({ source: 'hf-preview', type: 'select', index: i }, '*');
        });
      });
      // The renderer mounts a clip only inside [data-start, data-start +
      // data-duration), so the preview hides it outside that window too.
      // Video and audio play on their own clock while the preview plays and
      // are re-seeked only after a real jump (a loop, a scrub), as OpenVideo
      // does: a seek empties the decoder's buffer, so seeking every frame
      // stalls them. Paused, they follow the playhead closely, so scrubbing
      // shows the frame the render will. A <video> is muted, as HyperFrames
      // renders it; sound comes from an <audio> clip, which plays.
      clips = [].slice.call(document.querySelectorAll('.clip')).map(function (el) {
        var media = el.tagName === 'VIDEO' || el.tagName === 'AUDIO';
        if (media) { try { if (el.tagName === 'VIDEO') el.muted = true; el.pause(); } catch (e) {} }
        return { el: el, media: media, start: parseFloat(el.getAttribute('data-start')) || 0,
                 offset: media ? sourceOffset(el) : 0, duration: parseFloat(el.getAttribute('data-duration')) };
      });
      parent.postMessage({ source: 'hf-preview', type: 'meta', duration: duration }, '*');
      last = performance.now();
      requestAnimationFrame(tick);
    });
    // HyperFrames accepts both attributes. A valid playback-start takes
    // precedence, including an explicit zero.
    function sourceOffset(el) {
      for (var name of ['data-playback-start', 'data-media-start']) {
        var raw = el.getAttribute(name);
        if (raw != null && raw.trim() !== '' && isFinite(Number(raw)) && Number(raw) >= 0) return Number(raw);
      }
      return 0;
    }
    // One media clip against the playhead: \`at\` is where in the clip it
    // should be. Playing, drift is tolerated (0.75 s video, 0.25 s audio) and
    // only a jump re-seeks; paused, it follows the source position. A clip about
    // to start is placed exactly first (a trim smaller than the drift would be
    // missed otherwise), once: if the browser then refuses to play it (an
    // autoplay policy), it is left where it is, not placed again every frame.
    // A seek already in flight is waited out first, never played on top of.
    // Past the clip's end it holds the last frame, as the render does.
    function syncMedia(el, live, at, natural) {
      try {
        if (!live) { el._om = false; if (!el.paused) el.pause(); return; }
        if (at >= natural) {
          el._om = false;
          if (!el.paused) el.pause();
          if (!el.seeking && Math.abs(el.currentTime - (natural - 0.001)) > 0.05) el.currentTime = natural - 0.001;
          return;
        }
        var busy = el.seeking;
        var drift = playing && (el._om || !el.paused) ? (el.tagName === 'AUDIO' ? 0.25 : 0.75) : 0.001;
        if (!busy && Math.abs(el.currentTime - at) > drift) el.currentTime = at;
        if (playing && el.paused && !busy) { el._om = true; var started = el.play(); if (started && started.catch) started.catch(function () {}); }
        if (!playing) { el._om = false; if (!el.paused) el.pause(); }
      } catch (e) {}
    }
    function tick(now) {
      requestAnimationFrame(tick);
      var dt = (now - last) / 1000; last = now;
      if (playing) { playhead += dt; if (playhead > loopEnd) playhead = loopStart; }
      tls.forEach(function (tl) { try { tl.time(Math.min(playhead, tl.duration())); } catch (e) {} });
      // The render's last frame is just before the end, so parking the
      // playhead at the very end shows that frame, not an empty stage.
      var t = Math.min(playhead, duration - 0.001);
      clips.forEach(function (c) {
        // No data-duration: a media clip runs its own length, anything else
        // stays to the end.
        var natural = c.media && isFinite(c.el.duration) ? c.el.duration : Infinity;
        var span = isFinite(c.duration) ? c.duration : Math.max(0, natural - c.offset);
        var live = t >= c.start && t < c.start + span;
        if (live !== c.live) { c.live = live; c.el.style.visibility = live ? '' : 'hidden'; }
        if (c.media) syncMedia(c.el, live && isFinite(natural), c.offset + (t - c.start), natural);
      });
      parent.postMessage({ source: 'hf-preview', type: 'time', t: playhead, duration: duration }, '*');
    }`;
  // Media is referenced as a relative `assets/<key>` path (what the renderer
  // needs, since it writes files into the project's assets/ dir). The preview
  // iframe has no such dir, so rewrite those references to the served R2 URL.
  const rewritten = html.replace(/(["'(])assets\//g, "$1/api/uploads/");
  // The renderer embeds every Google Fonts family the composition names, by
  // name; the preview loads the same ones, or it shows a system font instead.
  const fonts = fontFamiliesIn(html)
    .map((f) => `<link rel="stylesheet" href="${googleFontsHref(f).replace(/&/g, "&amp;")}" />`)
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8" />
${fonts}
<style>html,body{margin:0;padding:0;background:#000;overflow:hidden}</style>
<style id="om-unfitted">body > [data-composition-id]{opacity:0}</style>
<style id="om-places">${PLACEHOLDER_CSS}</style>
</head><body>
${guideUrl ? `<img id="om-guide" src="${guideUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" alt="" style="position:absolute;left:0;top:0;transform-origin:top left;object-fit:cover;pointer-events:none" />` : ""}
${rewritten}
<script>${harness}</script>
</body></html>`;
}

export default app;
