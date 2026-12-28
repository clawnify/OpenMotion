# OpenMotion — agent guide

This app turns **HTML compositions into MP4 videos** using HeyGen HyperFrames.
You author compositions as plain HTML, the user drops in media (logos, product
demos), and renders run on the managed Clawnify render service. You never touch
Chrome or FFmpeg — you write HTML and call this app's API.

Base URL: this app's own origin. All endpoints are under `/api`.

## Applying the deploy answers

The deploy page asks two questions. Use them for the user's first composition:

- `brand_name`: put it in the opening title of the first composition, and use it
  to name that composition (`<brand_name> intro`).
- `use_case`: pick the shape from it (a social ad or reel is 1080×1920, a feed
  post 1080×1080, a launch or demo clip 1920×1080) and write a short first
  composition for it. Do not render it: the editor's preview is the video.

If an answer is missing, keep the starter composition as it is.

## Requests from the app's chat

The app opens the chat with a draft the user sends:

- From the video list: `Make a new video in OpenMotion: <brief>`. Create the
  composition and open it for them at the app path `/<composition id>`. Export
  only if they asked for a file (see Exporting). If the brief names a link to
  a web app and asks for a demo, walkthrough or screen recording of it, follow
  "Product demos of a web app".
- From a template: `In the OpenMotion video "<name>", a template with empty
  places for a demo recording and for me: …`. The video is already made and
  open, and its places are empty. Fill them as "Templates" says; do not make
  another video.
- From the editor: `In the OpenMotion video "<name>": …`, sometimes naming a
  clip and its start time. The chat context carries the open video as a record
  of type `composition` with its `id`. Change that composition with
  `PUT /api/compositions/{id}`; do not create a new one.
- From a series page: `Make the next video in the OpenMotion series "<name>":
  <brief>`. The chat context carries the series as a record of type `series`
  with its `id`. Make the video in that series (see Series).

The editor reloads the preview after your write and keeps the playhead where
it was. When the user has unsaved edits it asks them before taking your
version, so a write never silently replaces their work.

## The brand

The user can save a brand once (the Brand page, `/brand`): colours by role,
a heading and a body font, a logo, and notes. Read it with `GET /api/brand`
before you write or restyle a video:

```json
{ "set": true, "background": "#fff8ef", "text": "#1d1a16", "accent": "#e4572e",
  "secondary": "#2e86ab", "heading_font": "Playfair Display", "body_font": "Inter",
  "logo_asset_id": "5b1d…", "logo": { "id": "5b1d…", "key": "acme-logo.svg", … },
  "notes": "Calm. No exclamation marks." }
```

When `set` is true:

- **Colours are strict.** Use the hex values as given, for the role they
  name: `background` behind everything (keep a light brand light), `text` for
  copy, `accent` for the one thing to look at, `secondary` for the rest. A
  lighter or darker shade of one (same hue), or one at an opacity, is fine,
  and so are greys, black and white (shadows, scrims). Do not invent a new
  hue. A field that is `null` is free.
- **Fonts are strict.** Name them in `font-family` exactly as given, with a
  generic fallback: `font-family:'Playfair Display',serif`. The renderer
  fetches any Google Fonts family by that name; do not add a `<link>` for it.
- **The logo** is `assets/<logo.key>`. Show it where the notes say, or at the
  start and the end. Never stretch it: set one of width or height.
- **Notes** are the user's own do's and don'ts: follow them.
- Sizes, layout and motion stay yours: the brand pins colour and type, not
  the frame.

A new video made in the app already starts in the brand. A colour outside it
comes back in `lint` as the warning `off_brand_color` (see Lint): fix it,
unless the user asked for that colour.

The user can also set it from the chat ("our colours are …"):
`PUT /api/brand` with only the fields to change, `null` to clear one:
`{ background, text, accent, secondary }` as `#rrggbb`,
`{ heading_font, body_font }` as Google Fonts family names (a name Google
Fonts does not know is refused with 400: names are case sensitive),
`logo_asset_id` (an image asset), `notes`. `DELETE /api/brand` clears it.
Changing the brand does not restyle existing videos: offer to, one at a time.

## Series

A series is a set of videos on one subject, made to one format, in order (a
product's explainers, a weekly tip). Its `notes` are the format: length, intro
and outro, tone, which voice says what. It can name a `template` its new
videos start from and a `voice_id` for their voiceovers.

When the user asks for several videos on one subject:

1. `GET /api/series` and reuse the series on that subject. If there is none,
   `POST /api/series { name, description, url?, notes, template?, voice_id? }`
   (`description` is the subject in one line), with the format they gave in
   `notes`. No format given: ask once, and write the answer there.
2. Before each video, `GET /api/series/{id}`. Follow its `notes`, pass its
   `voice_id` to `POST /api/speech`, and look at the videos already in it so
   the new one continues them instead of repeating them.
3. Make it in the series: `POST /api/compositions { series_id, name, … }`. It
   goes last. Sent without a `template`, `html` or size of its own, it starts
   from the series' template.
4. Keep the order: `PUT /api/series/{id}/order { ids }`, every video in it
   once, first to last. A video made another way (a product demo) joins with
   `PUT /api/compositions/{id} { series_id }`.

The format lives in the notes. Do not ask the user for it again with each
video, and do not copy it into each video's description. A video that has a
`series_id` follows that series' notes whenever you change it. A new format
goes in the notes (`PUT /api/series/{id} { notes }`) and applies to the
videos made after it; offer to redo the earlier ones, one at a time.

## Composition format (HyperFrames)

A composition is one HTML fragment with a root element carrying
`data-composition-id`, `data-width`, `data-height` and `data-duration` (the
video's length in seconds). Timed elements get
`class="clip"` plus `data-start` / `data-duration` (seconds) /
`data-track-index`. Animate with a **paused** GSAP timeline registered on
`window.__timelines[<composition-id>]`.

```html
<div id="root" data-composition-id="promo" data-start="0" data-duration="8" data-width="1920" data-height="1080"
     style="width:1920px;height:1080px;background:#0b1020;position:relative;font-family:sans-serif">
  <img src="assets/logo.png" class="clip" data-start="0" data-duration="6" data-track-index="0"
       style="position:absolute;top:80px;left:80px;width:160px" />
  <h1 id="title" class="clip" data-start="0.5" data-duration="6" data-track-index="0"
      style="position:absolute;top:48%;left:50%;color:#fff;font-size:90px">
    Introducing Northwind
  </h1>
  <video src="assets/demo.mp4" class="clip" data-start="2" data-duration="6" data-track-index="1"
         style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" />
  <script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
  <script>
    gsap.set("#title", { xPercent: -50, yPercent: -50 }); // centre it with GSAP, not CSS
    const tl = gsap.timeline({ paused: true });
    tl.from("#title", { opacity: 0, y: 40, duration: 1 }, 0.5);
    window.__timelines = window.__timelines || {};
    window.__timelines["promo"] = tl;
  </script>
</div>
```

Keep `data-composition-id` unique per composition and matching the
`window.__timelines` key.

### Centre with GSAP, never with a CSS transform

A GSAP tween that moves or scales an element (`x`, `y`, `scale`, `rotation`)
rewrites its whole `transform`, so a CSS `transform: translate(-50%,-50%)` on
the same element is thrown away and the element jumps off centre. Leave
`transform` out of the CSS and centre with `gsap.set(el, { xPercent: -50,
yPercent: -50 })`, as above. Animate transforms and opacity only: tweening
layout properties such as `letterSpacing`, `width` or `top` snaps to whole
pixels and stutters in the render.

### Motion: vary it, don't animate everything the same way

Mechanical motion is the tell of a generated video: the same ease, the same
duration, the same "fade up 30px" on every element. Vary all three.

- **Start at 0.1-0.3s, never t=0.** A zero-delay first entrance reads as a jump
  cut. Offset it.
- **Vary the ease.** Don't put `power2.out` on everything. `expo.out` is a
  confident entrance, `sine.inOut` a soft one, `back.out` a playful one. No more
  than two tweens should share one ease. Entrances use an `.out` ease (fast,
  then settling); the occasional exit uses `.in`.
- **Vary the duration.** The slowest move should be roughly 3x the fastest. Fast
  (0.15-0.3s) reads as energy, slow (0.5-0.8s) as weight. Not 0.5s on everything.
- **Vary the entrance direction.** Not `y: 50, opacity: 0` on every element:
  come from the left, from the right, from `scale`, or from opacity alone.
- **Stagger by importance, not DOM order.** Whatever moves first reads as the
  most important. Overlap the entries and keep the whole stagger under ~0.5s.
- **Then let it hold.** Once everything is in, stop. Stillness after motion is
  what makes the motion land; don't keep animating for its own sake.

### Length: always set the root's `data-duration`

The root's `data-duration` is where the render stops. Set it to when the last
clip ends, or later if you want a hold at the end. Without it the renderer
takes the length of your GSAP timeline, which usually ends when the entrances
finish: clips that run to 8 s would render as a 2 s video. The app guards
against this (the preview, the timeline and the render all fall back to where
the last clip ends), but state the length so the video is the one you meant.
When you lengthen a composition, raise `data-duration` with it.

### Fonts: name one first, keep a generic as the fallback

Write `font-family:'Roboto Mono',monospace`, never `monospace` alone. The
renderer fetches any Google Fonts family by its exact name (case sensitive),
in a `style` attribute or a `<style>` rule, with no `<link>`. A list that
starts with a generic family comes out in Inter in the video, whatever the
preview shows: a `monospace` terminal or a `serif` quote turns sans-serif.
Fonts the renderer bundles render without a fetch: Inter, Roboto, Open Sans,
Lato, Poppins, Montserrat, Outfit, Nunito, Oswald, League Gothic, Archivo
Black, Playfair Display, EB Garamond, JetBrains Mono, IBM Plex Mono, Space
Mono, Source Code Pro, Noto Sans JP. For code,
`'JetBrains Mono',monospace`.

## Embedding the user's media

Media the user uploads lives in the **Media library** and is referenced from the
HTML by path: `assets/<key>`. Reference it as `<img src="assets/logo.png">` or
`<video src="assets/demo.mp4">`. At render time the app automatically ships only
the assets your HTML actually references — you don't attach them manually.
Images, video and sound of any size the library took are fine: the app hands
them to the render service once and reuses that copy for about 30 days. Other
files (an SVG, a font) go with each export and must stay under 20 MB together.
An export takes up to 20 distinct files, and one that is gone from the library
fails the export with its name: upload it again, or take it out of the HTML.

To list what's available: `GET /api/assets` → `[{ id, key, name, content_type,
duration, notes }]`. A sound also carries `loudness` and `peak_at` (see Music and
sound effects). `PATCH /api/assets/{id}` with `{ notes: "..." }` (or `null` to
clear) attaches free-text notes to any asset — useful for tagging recorded takes
with visual/gesture cues or marking older takes as archived.

**Visual video analysis (indexing takes or inspecting clips):**
`POST /api/assets/{id}/analyze` watches a video visually via Clawnify Services
(uses org credits, no extra API keys, works on staged videos up to 30 min / 500 MB)
and returns `202 { id, status: "analyzing" }`. Poll `GET /api/analyses/{id}`
every ~15–30 seconds until `completed` or `failed`.
- Default (`mode: "takes"`, `save_notes: true`): segments a recorded talking-head
  take by visual look, hand gestures, facial expression, framing, and motion
  energy (`low` / `medium` / `high`), returns structured `beats` with numeric
  `start_seconds` / `end_seconds`, and writes a compact beat map into
  `assets.notes` (preserving any leading `[tag]` markers). Pair those exact
  timestamps with `POST /api/lipsync { takes: [{ asset_id, start, duration }] }`
  so a single raw recording can be sliced directly without manual pre-cutting.
- Ad-hoc question (`{ prompt: "When does the pricing modal open?", save_notes: false }`):
  answers timing/visual questions on any screen recording or b-roll clip without
  overwriting `assets.notes`. Optional `window: { start, end }` and `fps` (0.1–2).
Use the exact `key` in `assets/<key>`. You can upload too: a multipart
`POST /api/assets` with the file in the field `file` (and `duration` in seconds
for a video or sound, when you know it), up to 30 MB. A bigger file goes as the
body itself, which the app streams to storage: `POST /api/assets?name=clip.mp4`
(and `&duration=` when you know it) with the file's `Content-Type`, e.g.
`curl --data-binary @clip.mp4 -H "Content-Type: video/mp4"`. The key is made
from the file name, lowercased, plus a short random suffix (`clip-3fa9c2d1.mp4`),
so reference the `key` the response returns, not the name you sent.

When the user attaches an image in the dashboard chat ("put my face at the
bottom"), upload it with `call_app_api`'s `files`; the bytes go straight to the
app and never pass through you:

```
call_app_api { method: "POST", path: "/api/assets",
               files: [{ field: "file", attachment: 1, filename: "face.jpg" }] }
```

`attachment` counts the images attached in this chat, newest first (1 = the
latest). Only the dashboard chat has `files`, and only for images (JPEG, PNG,
WebP, GIF, 5 MB each, up to 5 per call). A video or a sound has to be uploaded
by the user in the editor's Media sidebar.

Users upload in the editor's **Media** sidebar and click an item to put it in
the video at the playhead. That adds a clip on new lanes above the others,
drawn on top, with an id `media-<key>`: an `<img>` centred at up to 60% of the
frame (3 s), or a muted `<video>` filling the frame plus an `<audio>` of the
same file one lane up (the video's own length). When the user then asks to place it ("my face at the bottom", "logo in
the corner"), restyle that element; don't add a second copy.

Every clip is on screen only inside its window: it appears at `data-start`
and leaves `data-duration` seconds later. A `<video>` or `<audio>` clip plays
from its own beginning within that window, and scrubbing seeks it frame for
frame, so the preview shows the frame the render will. Give a video clip a
`data-duration` (shorter trims it, longer holds its last frame) so it counts
toward the composition's length.

## Templates

A template is a video that starts with its **layout set and its places
empty**: the shape, where things go, nothing in them. The user starts one from
**New video > Templates**; you make one with `POST /api/compositions
{ "template": "<id>" }` (a `name` is optional: it defaults to the template's).
Then you fill it, with as many clips as the video needs: one, or several in a
row, a voice, captions, music. A template is a start, not a form: change
anything.

| id | Shape | Layout |
|---|---|---|
| `avatar-demo-split` | 1080x1920 | The demo in the top half, the person in the bottom half. |
| `avatar-demo-circle` | 1080x1920 | The demo full frame, the person in a ringed circle at the bottom right. |

Each place is a **pane**: a `data-slot` container that sets the size and the
crop (`demo`, `avatar`), with an empty marker in it
(`<div data-placeholder="Demo recording"></div>`, a direct child of the pane).
The editor's preview draws
the marker as a dashed box with that name and hides it once the pane holds a
clip; the document itself draws nothing, so an export never shows it. To fill
a place:

1. Put the clips in the pane. The marker needs no clean-up: it hides itself in
   the preview and is an empty element in the video (delete it if you like).
2. Put the clips **inside the pane**, each `position:absolute;inset:0;width:100%;
   height:100%;object-fit:cover` (`contain` shows a landscape recording whole),
   with its own `data-start`, `data-duration` and a `data-track-index` shared
   by clips that follow each other. A pane crops every clip in it: the halves
   of a split, the circle. Several clips in a row are several `<video>`
   elements with consecutive `data-start`s.
3. A person's video is a muted `<video>` plus an `<audio>` of the same file
   (see Embedding the user's media): the sound is theirs. A demo recording
   stays muted.
4. Set the root's `data-duration` to the video's length (a template starts at
   10 s). A clip's `data-duration` longer than its file holds the file's last
   frame, shorter trims it. A place left unfilled exports as an empty pane (the
   circle's ring, shadow and fill stay), so fill both places, or delete the pane you
   do not use.
5. Captions go over the seam of a split, or above the circle, from
   `GET /api/assets/{voice}/captions` (see Captions from the voice). Keep them
   out of the person's face.

Set a person's crop with `object-position` (`50% 50%` centres a face that
sits mid-frame). If the person's voice or face is AI-made, show it on screen
(see Voiceovers and presenters, "Say it is generated"). A template adds no
label, chip or caption of its own.

The pane's size is percent for a split, so a changed format keeps it split;
the circle is pixels, so size it again after a change of format.

## Voiceovers and presenters (generated)

Two things the app can make for the user, on their own accounts (each bills
them directly): **speech** from a script in one of their ElevenLabs voices,
and a **presenter**, a photo of a person animated to speak a voice clip
(fal.ai). Both land in the Media library like an upload.

- **Voices:** `GET /api/voices` lists the voices in their ElevenLabs account
  (`?search=`, `?category=cloned` for their own cloned voice, `?page_token=`
  for more). Use the voice they name; if they name none, ask, don't pick one.
- **Voiceover:** `POST /api/speech { voice_id, script }` (optional
  `voice_model`, `voice_settings`, `name`) answers with an MP3 asset and its
  `duration`. Put it in the video as an `<audio class="clip">` like any sound.
- **Presenter:** `POST /api/presenters { image_asset_id, audio_asset_id,
  consent: true }` (optional `video_prompt` for gestures and expression,
  `resolution` `480p` (default) or `720p`, `max_seconds`, `name`). The voice
  is any MP3/WAV asset: one from `/api/speech`, or a recording they uploaded.
  It answers at once, `status: "generating"` (202), with `estimated_cost_usd`.
  A 30-second clip takes about three minutes: check
  `GET /api/presenters/{id}` first after about two minutes, then every 30
  seconds, never in a tight loop, until `completed` (its `asset_id` is the
  video) or `failed` (read `error`). Then use it as the `clip` of a screen
  demo's `pip` or `split` layout, or as a video clip of its own.

- **Lip sync (the person's own footage):** `POST /api/lipsync {
  take_asset_ids, audio_asset_id, consent: true }` — or pass
  `takes: [{ asset_id, start?, duration? }]` instead of `take_asset_ids` to trim
  each take to exact sentence/word timings (in seconds) or slice multiple windows
  from one master recording (optional `anchor_x` 0-1 for which part of a wide
  take stays in the vertical frame, `max_seconds`, `name`). The takes are videos
  the user recorded of themselves talking (with sound: the model refuses a silent
  video), used in the order given; the voice is any MP3/WAV asset, usually from
  `/api/speech` in their cloned voice. Generate the voice first when aligning
  gestures to specific lines so you can size each take's `duration` from its
  `words` timestamps. The app cuts the takes into one vertical track as long as
  the voice, then HeyGen's lip-sync model reshapes only the mouth, so the result
  is their real face and movement saying the new words. **Prefer it to a presenter whenever
  the user has takes**: it looks like them; a presenter invents the motion. Takes
  shorter in total than the voice are refused before anything is spent (record a
  longer take or split the script); it never loops or cuts the voice. It answers
  202, `status: "editing"`; check `GET /api/lipsync/{id}` after about a minute,
  then every 30 seconds, through `syncing` to `completed` (`asset_id` is the
  clip) or `failed` (`error`). A `warning` on a completed clip means its length
  is off the voice's, or that the provider's copy could not be deleted (it says
  which; pass it on). Needs Clawnify Services (it runs on deployed apps).

**Lip sync runs on the user's own account, never ours.** It is an integration
they connect, so the provider's terms bind them. Two providers, same model:
`heygen` (HeyGen directly, on their HeyGen key) and `fal` (fal.ai, HeyGen's
model, on their fal key). `GET /api/lipsync/providers?seconds=<voice length>`
lists both with `connected`, `runs_on` and, for each connected one,
`estimated_cost_usd`:

- Before starting, tell the user the chosen provider's `runs_on` line as
  written, for example "Runs on your HeyGen account. HeyGen's terms apply to
  the video and voice you send."
- Both connected: ask which one, with each `runs_on` line and price, and send
  `provider` in `POST /api/lipsync`. Without `provider` the app uses HeyGen
  when it is connected, else fal.ai.
- Neither connected (`default: null`): tell them to connect HeyGen or fal.ai
  under Integrations (the `connect` line says it), then wait.

**Consent.** Send `consent: true` only when the person in the photo or the
takes is the user, or the user says that person agreed to be animated or
lip-synced. Never for anyone else, a public figure included. The app records
who confirmed it, and when.

**Cost: ask first.** fal.ai bills the user per second of video, rounded up:
about $0.07 at 480p and $0.14 at 720p. Before `POST /api/presenters`, tell the
user what it will cost (the voice clip's `duration` from `GET /api/assets`,
times that rate) and wait for a yes. Voice clips over `max_seconds` (60 unless
raised, at most 300) are refused before anything is spent, with what they would
cost: raise `max_seconds` only when the user has agreed to that length and
price. Lip sync on fal.ai is about $0.10 a second; on HeyGen the price is
HeyGen's own estimate for their account (HeyGen publishes no API price). Quote
`estimated_cost_usd` from `GET /api/lipsync/providers?seconds=` (plus the cut
on Clawnify Services) and wait for a yes before `POST /api/lipsync`. When it is
`null`, HeyGen could not price it ahead of time (`price_note` says why): say
so, and that they can check it in their HeyGen account, before asking.

**Say it is generated.** A presenter or a lip-synced clip is an AI-generated
likeness (library names end in "(AI presenter)" or "(AI generated)"). Wherever
the video is published, say so, for example a caption "AI-generated" in the
video or in the post, and switch on the platform's own AI label.

**Not connected:** a 409 names the missing service (`services` when lip sync
has neither). On Clawnify the user connects fal.ai, ElevenLabs or HeyGen under
Integrations; self-hosted, the app reads `FAL_KEY`, `ELEVENLABS_API_KEY` and
`HEYGEN_API_KEY`.

## Captions from the voice

Most people watch with the sound off, so a video with a voice gets captions,
timed to the words. Never time them by guessing or by dividing the script
evenly: every voice can carry the time of each word it speaks.

- **Speech made here has them.** The asset from `POST /api/speech` comes back
  with `words: [{ text, start, end }]` (seconds into the file), and a
  presenter video made from that voice carries the same words.
- **A recording or video they uploaded** gets them with
  `POST /api/assets/{id}/transcribe` (optional `{ language: "en" }`; it is
  detected when left out). It uses their ElevenLabs account, like speech, and
  takes a few seconds for a minute of audio. Files over 50 MB are refused. An
  empty `words` list means nobody speaks in it. A 502 saying the key "is
  missing the permission speech_to_text" means their ElevenLabs key is
  restricted: nothing was charged; they turn on Speech to Text for that key
  in ElevenLabs, then ask again.
- `GET /api/assets` shows `word_count` per asset (`null`: no timings yet);
  `GET /api/assets/{id}` has the words.

Then ask for the lines, timed for the video:
`GET /api/assets/{id}/captions?offset=<the voice clip's data-start>&max_words=4`.
It answers `lines: [{ text, start, end, until, words }]`, already moved to video
time. `until` is when the line leaves: the next line's start after a short gap
(so captions don't blink), else 0.2 s after its last word.
A line never runs across a sentence end, a comma or a pause of 150 ms or more,
and a longer phrase is spread evenly over lines of at most `max_words`
(2 to 3 for a punchy short, 3 to 5 conversational, 4 to 6 calm). Paste the
lines into the composition as they come:

```html
<div id="captions" class="clip" data-start="0" data-duration="31.6" data-track-index="8"
     style="position:absolute;left:60px;right:60px;bottom:520px;text-align:center;
            color:#fff;font:800 64px/1.15 sans-serif;text-shadow:0 2px 12px rgba(0,0,0,.6)"></div>
<script>
  // From GET /api/assets/{voice}/captions?offset=0, unchanged.
  var LINES = [{ "text": "Plan the week", "start": 0.21, "end": 0.98, "until": 1.02 },
               { "text": "in one minute.", "start": 1.02, "end": 1.9, "until": 2.1 }];
  var box = document.getElementById("captions");
  LINES.forEach(function (line, i) {
    var el = document.createElement("div");
    el.textContent = line.text;
    el.style.cssText = "position:absolute;left:0;right:0;bottom:0;opacity:0";
    box.appendChild(el);
    tl.fromTo(el, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.18, ease: "power2.out" }, line.start);
    tl.set(el, { opacity: 0 }, line.until);
  });
</script>
```

The script goes after `tl` is made and before it is registered. Rules that keep
captions readable and right in the render:

- **One line on screen at a time**, and every line ends with a `tl.set` that
  hides it at its `until`: a fade alone leaves it visible if the playhead
  lands mid-fade.
- **Place them in the safe area**: in a vertical video, the lower middle
  (about 500 to 700 px from the bottom), clear of the platform's buttons and
  caption bar; in a landscape one, 80 to 120 px from the bottom. Never over a
  face: move them above a presenter's head or to the other half in a split.
- **Size for a phone:** 56 to 80 px in a 1080-wide video, heavy weight, with a
  shadow or a backing so they read on any frame. Keep each line inside the
  frame (left and right insets, as above); shorten `max_words` rather than
  shrinking the type.
- **Style to the tone.** A launch can pop each line in (`back.out`); a calm
  explainer fades. For a word-by-word highlight, use each line's `words` the
  same way, one span per word, each lit at its own `start`.
- **If the voice clip moves**, ask for the lines again with its new
  `data-start`: the timings follow the offset you pass, not the clip.

## Music and sound effects (generated)

Don't synthesise sound in code (oscillators, Web Audio beeps): it renders as
thin "ticky" synth noise that cheapens the picture. When the video needs sound,
make it from the user's ElevenLabs account, the same connection as their voices
(it uses their ElevenLabs credits), or use a track they uploaded.

- **Music bed:** `POST /api/music { prompt, seconds }` (optional
  `instrumental`, default `true`; `music_model`; `name`) answers with an MP3
  asset when the track is done, about 10 to 15 seconds for a 30 to 60 second
  track. `seconds` is the video's length (3 to 600): a clip that runs past the
  end makes the video longer. Describe genre, mood, instruments and tempo
  ("warm lo-fi beat, soft keys, 90 bpm"); a named tempo comes out close to it
  (90 bpm measured 89.6), so cuts can fall on its beats, every 60/bpm seconds
  (0.667 s at 90 bpm). The track ends itself, fading out over its last 2 to 6
  seconds, and may start at full level. Keep it instrumental under a
  voiceover; sung lyrics fight the voice.
- **Sound effect:** `POST /api/sound-effects { prompt }` (optional `seconds`
  0.5 to 30, `loop` for an ambience that repeats seamlessly,
  `prompt_influence` 0 to 1, `name`). One file per kind of sound ("soft
  whoosh", "mouse click", "riser into a reveal"); reuse it wherever that sound
  recurs, each use its own `<audio>` with its own `id`. Always send `seconds`
  near the sound's own length (a click 0.5, a whoosh 0.8): without it a click
  came back 2 s long with its hit at 1.87 s.

Put each in the video as an `<audio class="clip">` on a lane of its own:

```html
<audio id="music" class="clip" src="assets/music/3f9c....mp3"
       data-start="0" data-duration="31.6" data-track-index="9" data-volume="0"></audio>
<audio id="whoosh-2" class="clip" src="assets/sfx/a81e....mp3"
       data-start="4.1" data-duration="0.8" data-track-index="10" data-volume="0.6"></audio>
```

**Mixing.** Speech is the loudest thing in the video, music sits under it. A
sound effect keeps one level, its `data-volume`. The music's level comes from
the timeline: give it `data-volume="0"` and set every level with `fromTo`,
starting at the clip's own start. Fade it in, hold it low under the voice, and
fade it out by the end:

```js
tl.fromTo("#music", { volume: 0 }, { volume: 0.08, duration: 1 }, 0);
tl.fromTo("#music", { volume: 0.08 }, { volume: 0, duration: 1.5, immediateRender: false }, 30.1);
```

Never `tl.to` on `volume`: in the render it starts from the clip's
`data-volume`, not from where the last tween left it (a fade-out meant to start
at 0.25 jumps to full volume first). And never leave `data-volume` at 1 under a fade-in:
the first frame plays at full level, an audible pop. Every `fromTo` after the
first on the same clip takes `immediateRender: false` in its second object,
or its start level leaks to before it begins (as above).

**Set levels and timing from the numbers, not by guessing.** You cannot hear
the video, so every sound in the library is measured from its samples:
`loudness` (integrated loudness in LUFS, the measure ffmpeg's `ebur128`
reports) and `peak_at` (seconds from its start to its loudest moment, as it
plays). The asset that `/api/speech`, `/api/music`, `/api/sound-effects` and an
upload answer with carries them. A sound added before measuring existed gets
them on its first `GET /api/assets/{id}`. They are `null` for silence or a
format the app cannot read (only MP3 at 32, 44.1 or 48 kHz, and WAV, are).

- **Music under a voice:** 12 dB under it. Hold the music at
  `10^((voice.loudness - 12 - music.loudness) / 20)`, e.g. a voiceover at -24
  and a generated bed at -14 LUFS: `10^(-22/20)` = 0.08. Without the numbers,
  0.1. Without a voice, hold it at 0.6 to 0.8.
- **An effect on a moment:** start the clip `peak_at` seconds before it, so
  its hit lands on the moment and not its file start: a click with `peak_at`
  0.31 for a cursor landing at 4.40 s starts at 4.09. It varies from file to
  file (generated clicks have hit at 0, 0.10 and 0.31 s), so use each file's
  own number, never a guess. For a cue earlier than the sound's peak, start
  the clip at zero and trim its lead-in with `data-media-start`. For example,
  to land a sound with `peak_at=1.27` on a word at 0.10 s, use
  `data-start="0" data-media-start="1.17"`. Set `data-duration` to the part
  of the sound you want to keep after the trim. For music with several hits,
  pick the attack for that cut from the track's waveform.

Keep effects sparse: one per transition or tap, not on every element.

**If the call times out** before it answers, the track may still arrive:
each call is billed, so look at `GET /api/assets` (newest first) for it
before asking again.

**Key without the permission:** a 502 saying the API key "is missing the
permission music_generation" (or `sound_generation`) means the user's
ElevenLabs key is restricted. Nothing was made or charged. They turn on Music
or Sound Effects for that key in ElevenLabs (or connect a key that has them),
then ask again.

## Product demos of a web app (screen-recording style)

When the user asks for a demo, walkthrough or "screen recording" of a web app
at a link, the video shows that app being used: a cursor moves like a hand to
a control and clicks it, drags an item onto a canvas, draws a connection or
types, the page changes, and the camera zooms to what matters.

Build it from **stills of the real app, one per state, captured in a real
browser**, never from an `<iframe>` of the link. The renderer cannot click
inside an iframe or rewind it, and most apps refuse to be framed at all
(`frame-ancestors`). A still per state, with the cursor and camera animated on
top by the app, renders the same every time and works for any page you can
open. Typing is real too: stills taken while the text went in.

**Plan 3 to 6 steps.** For each: the state the page is in, what to point the
viewer at (`focus`), and the one action that reaches the next state:

| Action | What the video shows | Step length |
|---|---|---|
| `click` | cursor travels, presses, ripple, the page changes | 3.5 s (at least 2) |
| `drag` | the item is picked up and its ghost follows the cursor to the drop | 3.4 s (at least 2.2) |
| `connect` | a line grows from one handle to the cursor and lands on the other | 3.4 s (at least 2.2) |
| `type` | cursor clicks into the field, the camera punches in on it, the text goes in | 4.5 s (at least 2.5) |

The last step usually has no action: 2 to 3 s to look at the result.

The camera zooms in only where the cursor is about to act: a viewer reads a
zoom as "a click is coming here". So a `focus` that holds the step's action (a
row whose button is clicked) zooms to it, and a `focus` with no action inside it
(a result to look at, or a step that then clicks somewhere else) is a spotlight
instead: the page dims around it and a ring marks it, the camera stays wide, and
the spotlight goes when the cursor sets off for the action. To end on a zoom,
end on an action, such as opening the record the video is about.

**Make it from the link, in this app.** You need no browser of your own: the
app walks the page in a real browser on Clawnify's capture service.

1. **Look at the page.** `POST /api/demos/outline { url }` answers with
   `image_url` (a screenshot of the page) and `controls`: each visible control
   with its `text`, a `selector`, its `box`, and for controls with no text of
   their own (a node's handle) the `context` they sit in and a `within`
   selector for that container. Pass `wait_gone: "Loading"` if the page shows
   a loading message first.
2. **Plan 3 to 6 steps** from what the user wants shown, naming elements by
   what they say. To see where a step leads before committing to it, outline
   again with the steps so far: `{ url, steps: [...] }` returns the page those
   steps end on.
3. **Make it**: `POST /api/demos { name, url, steps, wait_gone? }`. The app
   captures every state for real, puts the stills in the Media library and
   answers with the composition (and `lint`, and `warnings` for any click
   target that matched several controls). Open it for the user at
   `/<composition id>`.

A step is `{ focus?, seconds?, <one action> }`. After a click the capture also
records what the app does about it (a menu opening, a modal fading in, a tab
sliding over) as a short video, played from the moment the cursor presses, so
the demo shows the app's own motion rather than a cut. Nothing to ask for: it
is on for every click, and a click that changes the screen at once simply has
none. Add `"motion": false` to a click step to skip it.

```json
[
  { "drag": { "from": { "text": "Prompt", "selector": "[draggable=true]" },
              "to": { "x": 700, "y": 560 } } },
  { "type": { "into": { "selector": "[contenteditable=true]",
                        "within": { "text": "PROMPT 2", "closest": ".react-flow__node" } },
              "text": "A neon city skyline at dusk, retro poster style" } },
  { "connect": { "from": { "selector": ".react-flow__handle-right",
                           "within": { "text": "PROMPT 2", "closest": ".group.flow-node" } },
                 "to": { "selector": "[data-handleid=\"prompt\"]" } } },
  { "focus": { "text": "Outputs" }, "click": { "text": "Outputs" } },
  {}
]
```

A locator is `text` (the smallest visible element containing it; for a click
or a drag, controls win), `selector`, or both, plus `closest` to grow the match
to an ancestor such as its card and `within` to search only inside another
locator's match. A drop target can be a page point `{ "x", "y" }`. `seconds`
defaults to the action's length above. The browser is signed out and starts
fresh each time, so demo and claim workspaces work, and pages behind a login
do not.

**The page is not changed.** Unless you pass `allow_writes: true`, the
browser's save requests are blocked: the page changes on screen and nothing is
stored. Keep that default for any link that is someone's real workspace (a
claim link opens a prospect's real apps), so the demo leaves nothing behind.
Pass `allow_writes: true` only for disposable data, such as a public demo
workspace, and only when a step's result shows up after the server answers
(the response's `warnings` say how many requests were blocked).

**Never click** anything that commits, buys, sends, deletes, signs in or
claims (a "Claim this workspace" or "Use this app" button, a checkout, a send
button): the video should show the product, and some of those act for real.

**Refresh a demo** after the app changed: `POST /api/demos { composition_id }`
captures it again from the steps it was made with (kept inside the
composition) and swaps in the new stills, and nothing else: its layout, clip,
titles, look and timing stay as they are. With as many steps as before, each
keeps its start and length; with a different number they run on from the
first one's start.

**Layouts are shortcuts.** For a new demo, `layout` builds a common shape in
one go, so you don't hand-write it:

- `{ "kind": "split", "demo": "top", "clip": "<video asset key>" }`: the demo
  in the top half, the clip (a talking head) in the bottom half; `"demo":
  "bottom"` swaps them. Use with `fit: "cover"` to fill each half.
- `{ "kind": "pip", "clip": "<video asset key>", "corner": "bottom-right" }`:
  the demo full frame, the clip in a round bubble.
- Optional `position` (`"50% 40%"`) moves the clip's crop, e.g. to keep a face
  in frame.

The clip plays muted with its sound on a separate `<audio>` (HyperFrames'
rule), for its own length, and unless the steps carry `seconds` they are spread
over that length. After it is made, the composition is ordinary HTML: move or
resize anything, and nothing snaps back. Layout and look options sent with a
`composition_id` are ignored (the response says so).

**Already have stills?** (taken by hand: viewport 1600×900 at scale 2, boxes as
`{x,y,w,h}` page pixels.) Upload each with a multipart `POST /api/assets`
(field `file`), then build the video from them:

`POST /api/compositions/screen-demo`:

```json
{ "name": "Studio: from prompt to outputs",
  "steps": [
    { "asset": "studio-1.png", "seconds": 4,
      "focus": { "x": 615, "y": 253, "w": 300, "h": 180 },
      "click": { "x": 1316, "y": 55, "w": 70, "h": 28 } },
    { "asset": "studio-2.png", "seconds": 3.5,
      "focus": { "x": 551, "y": 109, "w": 247, "h": 331 },
      "click": { "x": 26, "y": 324, "w": 240, "h": 28 } },
    { "asset": "studio-3.png", "seconds": 2.5 } ] }
```

A step's action is one of `click: box`, `drag: { from: box, to: box }`,
`connect: { from: box, to: box }` or `type: { box, frames: [asset keys] }`.

Optional: `composition_id` (swap these stills into that video, keeping its
layout and everything else),
`page` (the capture viewport, default 1600×900), `frame` (the video size,
default 1920×1080), `accent` (the click ripple and connection line as `r,g,b`,
use the brand's). By default the app fills the video edge to edge, with
nothing around it. Two looks are off unless the user asks for them:
`floating: true` shows the app as a floating window (rounded corners, a
shadow, `background` around it), and `tilt: true` opens with the app tilting
in from 3D and closes with it tilting away.
It answers like a create, with `lint`; a bad step answers 400 with `problems`.

The result is an ordinary composition: one `<img class="clip demo-step">` per
step (plus one per typed still, and a `<video class="clip demo-motion">` per
click that had motion), and a script that turns each step's
`data-start`, focus and action boxes into the camera, cursor and action. So moving or trimming a step on
the timeline moves its motion with it. A click's motion video is a clip of its
own; the editor moves it with its step, and when you move a step in the HTML,
move its motion clip too, so it still starts as the cursor presses.
Leave that script as it is; change the look around it.

A rebuild (`composition_id`) regenerates the whole composition from the
request, so anything added by hand since (a title, a caption, a moved step) is
replaced. For a demo that will be captured again, put what should survive in
the request (`background`, `accent`, the steps' `seconds`), and add titles or
captions only to a demo you will not rebuild.

## API

| Method | Path | Purpose |
|--------|------|---------|
| GET  | `/api/compositions` | List compositions: `?series_id=<id>` one series in order, `?series_id=none` the ones in no series |
| GET  | `/api/compositions/{id}` | Get one (includes `html` and `lint`) |
| POST | `/api/compositions` | Create `{ name, description?, html?, fps?, series_id? }`, or from a template `{ template, name? }` (see Templates), or a graphic with `width, height, duration, guide?, origin?` (see Graphics for another app) → the row with `lint` |
| POST | `/api/demos/outline` | A page's screenshot and visible controls, after optional steps (plan a demo) |
| POST | `/api/demos` | Make a product demo of a link, or refresh one (`composition_id`) |
| POST | `/api/compositions/screen-demo` | Build a product demo from stills you already have |
| PUT  | `/api/compositions/{id}` | Update any of `name/description/html/fps`, `series_id` (null takes it out), `position` → the row with `lint` |
| DELETE | `/api/compositions/{id}` | Delete |
| GET  | `/api/series` | Every series by name with its `video_count` (no notes) |
| GET  | `/api/series/{id}` | One series: its `notes`, `template`, `voice_id` and its `videos` in order |
| POST | `/api/series` | Create `{ name, description?, url?, notes?, template?, voice_id? }` → the series |
| PUT  | `/api/series/{id}` | Change any series field (partial; `null` clears) → the series |
| PUT  | `/api/series/{id}/order` | Reorder `{ ids }`: every video in it once, first to last → the series |
| DELETE | `/api/series/{id}` | Delete the series; its videos stay, in no series |
| GET  | `/api/brand` | The brand: colours, fonts, logo (with its `key`), notes, and `set` |
| PUT  | `/api/brand` | Change any brand field (partial; `null` clears) → the brand |
| DELETE | `/api/brand` | Clear the brand |
| GET  | `/api/assets` | List the media library (a sound with its `loudness` and `peak_at`, a voice with its `word_count`) |
| POST | `/api/assets` | Upload: multipart field `file` (30 MB), or the file as the body with `?name=` |
| POST | `/api/assets/uploads` | Open a chunked R2 multipart upload `{ name, type?, size? }` → `{ key, upload_id, part_size }` |
| PUT  | `/api/assets/uploads/{key}/parts/{partNumber}` | Upload one chunk `?upload_id=` (raw body with `Content-Length`) → `{ part_number, etag }` |
| POST | `/api/assets/uploads/{key}/complete` | Complete a multipart upload `{ upload_id, name, type?, duration?, parts }` → the asset |
| DELETE | `/api/assets/uploads/{key}` | Abort an unfinished multipart upload `?upload_id=` |
| GET  | `/api/assets/{id}` | One asset, with its `words`; measures an older sound on its first read |
| POST | `/api/assets/{id}/transcribe` | The words spoken in a sound or video, with their times `{ language? }` |
| GET  | `/api/assets/{id}/captions` | Its words as caption lines: `?offset=` (the clip's `data-start`), `?max_words=` |
| GET  | `/api/voices` | The user's ElevenLabs voices: `?search=`, `?category=`, `?page_token=` |
| POST | `/api/speech` | Script to speech `{ voice_id, script }` → an MP3 asset with its `words` |
| POST | `/api/music` | A music bed from a prompt `{ prompt, seconds }` → an MP3 asset |
| POST | `/api/sound-effects` | A sound effect from a prompt `{ prompt }` → an MP3 asset |
| POST | `/api/presenters` | Photo + voice clip to a talking-head video `{ image_asset_id, audio_asset_id, consent: true }` → the job at once |
| GET  | `/api/presenters/{id}` | One presenter: poll it until `status` is `completed` (`asset_id`) or `failed` |
| GET  | `/api/presenters` | List presenters, newest first: `?limit=` (default 20), `?before=<id>` for older |
| POST | `/api/renders` | Export `{ composition_id, format? }`: `mp4` (default), or `webm` / `mov` with transparency (only when a file is asked for) → returns the job at once |
| GET  | `/api/renders/{id}` | One export: poll it until `status` is `completed` or `failed` |
| GET  | `/api/renders` | List exports, newest first: `?composition_id=`, `?limit=` (default 50, max 100), `?before=<id>` for older |

## Authoring flow

1. Read the brief. Pick dimensions (1920×1080 landscape, 1080×1080 square,
   1080×1920 vertical/reel) from the use case.
2. `GET /api/brand` (see The brand) and `GET /api/assets` to see the user's
   logo / demo clips and their `key`s.
3. Write the composition HTML, referencing media as `assets/<key>`, and
   `POST /api/compositions` (or `PUT` to revise an existing one).
4. Read `lint` in the response (see Lint). If `errors` is above 0, fix each
   finding and `PUT` again before you report back.
5. Stop there. The preview in the editor is the video, frame for frame, so
   there is nothing to render to show the user a result.

## Lint

Every create, update and single read answers with `lint`: HyperFrames' own
linter run on the composition as the renderer will load it.

```json
"lint": { "errors": 1, "warnings": 0, "findings": [
  { "severity": "error", "code": "gsap_css_transform_conflict",
    "message": "...", "fix": "...", "line": 14 } ] }
```

These are mistakes that render without failing and look wrong in the MP4: a CSS
`transform` a GSAP tween throws away (the title is no longer centred), a
timeline never registered on `window.__timelines` (nothing moves), a tween on a
non-transform property, `Math.random()`. `fix` says what to change and `line`
is the line in the HTML you sent. `findings` lists at most 10, errors first;
the counts cover all of them. `lint` is `null` when the HTML is empty.

Fix every error before you report back. Warnings are worth fixing when the fix
is small. Two warnings are the app's own, not HyperFrames': `off_brand_color`, a
colour whose hue is in none of the brand's colours (only when a brand is set),
and `generic_font_first`, a font list that starts with `monospace` or `serif`
(see Fonts). `font_family_without_font_face` is reported only for a name
Google Fonts does not serve: fix the spelling or the case. The editor shows the same list to the user as an "issues" badge, with
an "Ask AI to fix" button that sends you the findings.

Two HyperFrames rules are never reported, because their fix (move a scene into
a separate sub-composition file) cannot be made in a one-document composition:
a track with many clips, and a scene wrapper with its own inner layout
(`<div id="s1" class="clip"><div id="s1i">…`). Both render correctly. Do not
add `data-composition-id` to a scene to silence anything: it changes how the
scene's children are timed.

## Exporting (only when a file is asked for)

Rendering makes an MP4 file. It takes from a minute to several and is metered, so do it
only when the user asks for a file: to download it, post it, send it or attach
it. "Make me a video" or "change the title" never needs a render; "send me the
video" or "export it" does.

`POST /api/renders { composition_id }` answers at once with the job,
`status: "rendering"` (202). The render runs in the background: a few seconds
of video take about a minute, a 90-second video about four minutes. Do not wait on
one request, and do not poll in a tight loop: each check is a call you pay
for. Check `GET /api/renders/{id}` first after about as many seconds as the
video is long, then every 30 seconds, until `status` is
`completed` (share its `output_url`) or `failed` (read `error`, fix, export
again). While rendering, `phase: "queued"` means it waits for the org's other
renders. Nothing is lost if you stop polling: the next look (yours, the
editor's, the export list's) finishes it. In the app this is the **Export**
button.

`format` is `mp4` unless the user wants a graphic to lay over footage: then
`webm` (VP9 with an alpha channel, what OpenVideo takes) or `mov` (ProRes
4444, for desktop editors). In those two, everything the composition does not
draw is transparent: the renderer clears the page's and the root's
backgrounds, so a full-frame backdrop has to be its own element.

## Graphics for another app

A graphic is a composition laid over someone's footage, usually asked for by
OpenVideo ("Add motion graphic"; this app declares `motion-graphics` in
`app.provides`). OpenVideo creates it through the platform's app proxy:

`POST /api/compositions { name, width, height, duration, fps?, guide?, origin? }`

- `width`, `height` (16 to 4096) and `duration` (seconds) are the shot's. With
  no `html`, the composition starts as a transparent canvas with one label.
  `fps` is rounded to 24, 30 or 60, the rates the renderer takes.
- `guide`: a frame of the shot as a `data:image/jpeg|png|webp;base64,` URI (at
  most 6 MB). The editor shows it behind the canvas; it is never part of the
  HTML, so no export contains it. The row answers with `guide_url`.
- `origin`: `{ app, path, label? }`, the app's slug and the page to return to.
  The editor then shows **Use in edit**, which renders a transparent WebM and
  opens `path` on that app with `motion_composition` and `motion_render` added
  to its query. The row answers with `origin`.

When you change a graphic, keep its root transparent and draw only what goes
over the shot: an outline, an arrow, a label. Place it against the guide.

## How rendering works (so you can reason about failures)

`POST /api/renders` ships your composition HTML + referenced assets to
Clawnify's managed render service, which runs `hyperframes render` in the
background; when it is done, the next look copies the MP4 into the app. The app itself does no rendering — it's a thin client. Failures usually
mean: a malformed composition (missing `data-composition-id`/dimensions, or a
timeline not registered on `window.__timelines`), or a referenced asset path
that doesn't match a real `key`. Read `error`, fix the HTML, render again.
