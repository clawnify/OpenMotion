-- Compositions: a HyperFrames HTML composition the user (or agent) authors.
-- width/height/duration live in the HTML's data-* attributes; we only keep the
-- render-time knobs the CLI needs (fps).
CREATE TABLE IF NOT EXISTS compositions (
  -- UUIDv4. The API supplies crypto.randomUUID(); this default covers any
  -- direct insert so the primary key (and the URL it appears in) is always a UUID.
  id TEXT PRIMARY KEY DEFAULT (
    lower(hex(randomblob(4))) || '-' ||
    lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', abs(random()) % 4 + 1, 1) ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6)))
  ),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  html TEXT NOT NULL DEFAULT '',
  fps INTEGER NOT NULL DEFAULT 30,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- A graphic made for another app (shared/graphic.ts). guide_key: a frame of
  -- the shot it goes over, in R2, shown behind the canvas in the preview and
  -- never rendered. origin: JSON {app, path, label}, where "Use in edit"
  -- sends the finished graphic back.
  guide_key TEXT,
  origin TEXT,
  -- The series this video belongs to (series.id), or null for none. No
  -- REFERENCES: deleting a series clears it on its videos in the API, and the
  -- videos stay. position: its place in the series, 1 first; null sorts last.
  series_id TEXT,
  position INTEGER
);

CREATE INDEX IF NOT EXISTS idx_compositions_series ON compositions(series_id, position);

-- Series: a named set of videos on one subject, made to one format, in order
-- (explainers of one product, a weekly tip, a course). The agent reads it
-- before it writes each video in the series, so the format is said once here
-- instead of in every prompt. Videos join it through compositions.series_id.
CREATE TABLE IF NOT EXISTS series (
  -- UUIDv4, like compositions.id.
  id TEXT PRIMARY KEY DEFAULT (
    lower(hex(randomblob(4))) || '-' ||
    lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', abs(random()) % 4 + 1, 1) ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6)))
  ),
  name TEXT NOT NULL,
  -- The subject, in one line.
  description TEXT NOT NULL DEFAULT '',
  -- A page about the subject, for whoever writes the videos.
  url TEXT,
  -- The format brief: length, intro and outro, tone, which voice says what.
  notes TEXT NOT NULL DEFAULT '',
  -- A template id (shared/templates.ts) a new video in the series starts
  -- from, or null to start from a shape like any other video.
  template TEXT,
  -- An ElevenLabs voice id, passed to POST /api/speech for the series' voiceovers.
  voice_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Media library: logos, product-demo clips, images the user uploads. Stored in
-- R2 under `key`; the composition HTML references them as `assets/<key>`.
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))),
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Edit-service staging pointer: uploaded once, reused by every export.
  -- Staged copies expire (~30 days); exports re-stage transparently when the
  -- pointer is missing or stale, so this is a cache, not a source of truth.
  service_key TEXT,
  service_key_expires_at TEXT,
  -- Media length in seconds, probed client-side at upload (the browser reads
  -- it from the local file instantly). Data, not a runtime probe — the
  -- timeline needs it synchronously, and moov-at-end files make network
  -- probing arbitrarily slow.
  duration REAL,
  -- A sound's measure, read from its samples on the server (audio-measure.ts):
  -- integrated loudness in LUFS, and seconds to its loudest sample, as it
  -- plays. Both null for silence or a format the app cannot decode;
  -- measured_at says it was tried, so it is tried once.
  loudness REAL,
  peak_at REAL,
  measured_at TEXT,
  -- What is said in it, word by word: JSON [{text, start, end}], seconds into
  -- the file (shared/words.ts). Speech made here has them from the voice
  -- provider; recordings get them from POST /api/assets/:id/transcribe. Null:
  -- never transcribed; []: nobody speaks.
  words TEXT,
  -- Free-text notes about the asset (e.g. visual/gesture cues for a recorded
  -- take, or "archive"). Editable via PATCH /api/assets/:id.
  notes TEXT
);

-- Render jobs: one row per render. The file (MP4, or a transparent WebM or
-- MOV) is stored in R2 and served from output_url. status: rendering | completed | failed.
CREATE TABLE IF NOT EXISTS render_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  composition_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'rendering',
  output_url TEXT,
  error TEXT,
  -- The media-library asset this render produced. A finished composition is
  -- footage: registering it keeps it reusable instead of a dead end that only
  -- ever gets downloaded.
  asset_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- The render service's job id. A render runs in the background there and
  -- is polled until it lands (src/server/exports.ts).
  service_job_id TEXT,
  -- The video's length when it was exported, for the media-library asset.
  seconds REAL,
  -- mp4, or webm / mov with an alpha channel (shared/export-format.ts).
  format TEXT NOT NULL DEFAULT 'mp4'
);

CREATE INDEX IF NOT EXISTS idx_render_jobs_composition ON render_jobs(composition_id);

-- Presenters: a photo and a voice clip (both media-library assets) turned into a
-- video of that person speaking, at fal.ai. One row per generation; settled when
-- looked at, like render_jobs (src/server/presenters.ts). status: generating |
-- completed | failed. The finished video becomes a media-library asset.
CREATE TABLE IF NOT EXISTS presenter_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'generating',
  image_asset_id TEXT NOT NULL,
  audio_asset_id TEXT NOT NULL,
  video_prompt TEXT,
  resolution TEXT NOT NULL DEFAULT '480p',
  audio_seconds REAL NOT NULL,
  estimated_cost_usd REAL NOT NULL,
  fal_request_id TEXT NOT NULL,
  fal_status_url TEXT NOT NULL,
  fal_response_url TEXT NOT NULL,
  asset_id TEXT,
  error TEXT,
  -- The consent record: the request confirmed the person shown agreed to be
  -- animated. Who (an email when a person asked), how the request came in, when.
  -- image_asset_id above says which photo.
  consent_by TEXT,
  consent_caller TEXT NOT NULL,
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Lip sync: the person's own takes cut to the voice's length (Clawnify
-- Services /video/edit), then the mouth reshaped to the voice with HeyGen's
-- model, on the user's own account: provider 'heygen' (HeyGen directly) or
-- 'fal' (through fal.ai; every job from before HeyGen direct).
-- status: editing -> syncing -> completed | failed. See src/server/lipsync.ts.
CREATE TABLE IF NOT EXISTS lipsync_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'editing',
  take_asset_ids TEXT NOT NULL,
  audio_asset_id TEXT NOT NULL,
  audio_seconds REAL NOT NULL,
  estimated_cost_usd REAL NOT NULL,
  voice_src TEXT NOT NULL,
  edit_job_id TEXT NOT NULL,
  fal_request_id TEXT,
  fal_status_url TEXT,
  fal_response_url TEXT,
  asset_id TEXT,
  error TEXT,
  warning TEXT,
  -- The consent record, as for presenters: the person in the takes agreed to
  -- be lip-synced. Who (an email when a person asked), how, when.
  consent_by TEXT,
  consent_caller TEXT NOT NULL,
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  provider TEXT NOT NULL DEFAULT 'fal',
  heygen_lipsync_id TEXT,
  -- 0 when the provider could not price the job ahead of time.
  estimated_cost_known INTEGER NOT NULL DEFAULT 1
);

-- The brand: one row (id 1) or none. Colours are #rrggbb, fonts are Google
-- Fonts family names, the logo is a media-library asset. Read by the agent
-- before it writes a video (GET /api/brand), used by a new video's starter,
-- and checked by the lint (src/shared/brand.ts).
CREATE TABLE IF NOT EXISTS brand (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  background TEXT,
  text TEXT,
  accent TEXT,
  secondary TEXT,
  heading_font TEXT,
  body_font TEXT,
  logo_asset_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Video analysis: watches an uploaded video via Clawnify Services
-- (/video/analyze) and extracts timestamped visual beats/notes or answers a
-- prompt. status: analyzing -> completed | failed. See src/server/analyze.ts.
CREATE TABLE IF NOT EXISTS analysis_jobs (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'takes',
  prompt TEXT NOT NULL,
  save_notes INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'analyzing',
  service_job_id TEXT NOT NULL,
  result TEXT,
  notes_written TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_analysis_jobs_asset ON analysis_jobs(asset_id);
