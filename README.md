# OpenMotion

[![Deploy with Clawnify](https://app.clawnify.com/deploy-button.svg)](https://app.clawnify.com/deploy?repo=clawnify/OpenMotion)

Part of the [Clawnify v1 library](https://www.clawnify.com/v1/motion-graphics?utm_source=github&utm_medium=readme&utm_campaign=OpenMotion): working internal apps you add to your workspace and adapt to your business.

Open-source **motion graphics as code**. A video is plain **HTML on a timeline**: write it yourself or have an AI agent write it, drop in your own media (logos, product demos), scrub the preview, and render to **MP4**. An open-source app template provided by [Clawnify.com](https://clawnify.com).

Built on **[HyperFrames](https://github.com/heygen-com/hyperframes)** (HTML to MP4, Apache-2.0), so there is no proprietary format and no per-seat license.

## Why

Agents are already good at writing motion graphics as code. Where it gets hard is the last ten percent: a title a little too low, one transition too many. OpenMotion keeps every video as readable HTML with a visual timeline on top, so a person can fix what the agent made without starting the prompt over.

## Features

- **Describe a video**: inside Clawnify, write what you want (what it is for, how long, vertical or landscape) and your AI agent builds it. **Ask AI** in the editor changes the video on screen, and the preview updates in place.
- **Templates**: start from a layout with its places empty, in **New video > Templates**: the demo above and you below, or you in a circle over the demo. Fill them with your own clips, as many as the video needs, or ask the AI to.
- **Timeline editor**: drag a clip to move it or onto another track, drag its edges to trim it, zoom in to the frame, and undo anything (Cmd/Ctrl-Z). Clips snap to the playhead and to each other, and every change is written back to the composition's timing attributes.
- **Catches what would render wrong**: every save runs HyperFrames' own linter, so a title a GSAP tween knocks off centre or a timeline that never plays shows up as an issue with its fix before you export, and **Ask AI to fix** hands the list to your agent.
- **Series**: a set of videos on one subject, made to one format, in order. Write the format once (length, intro and outro, tone, which voice) and pick a template and a voice: new videos in the series start from that template and your agent follows the format, so you never repeat it in a prompt. Reorder the videos on the series page; deleting a series keeps its videos.
- **Your brand, set once**: save your colours (background, text, accent, secondary), a heading and a body font (any Google Fonts family) and your logo on the Brand page. New videos start in it, your agent writes every video in it, and a colour outside it shows up as an issue.
- **Live preview**: one clock keeps the preview and the timeline in sync.
- **Bring your own media**: upload logos, photos, product clips and sound in the Media sidebar and click one to put it in the video at the playhead, or reference it by path (`assets/your-logo.png`) in the HTML.
- **Export when you need a file**: the preview is the video, so nothing renders until you export. Export makes a real MP4 in the background, downloads it when it is ready and keeps it in your media library. A long video or a closed tab loses nothing: reopen the video and the export picks up where it was.
- **Graphics over your footage**: export a transparent WebM or MOV, so a label, an arrow or an outline lays over a shot in a video editor. From OpenVideo, **Add motion graphic** opens a graphic here at the shot's size with a frame of the shot behind the canvas as a guide, and **Use in edit** puts the finished graphic back on that layer.
- **Voiceovers and presenters**: turn a script into speech in one of your ElevenLabs voices, and a photo plus a voice clip into a video of that person speaking (fal.ai). Both land in your media library, run on your own accounts, and need the person's consent to animate them.
- **Lip sync on your own takes**: your recorded takes are cut to a new voice clip's length and HeyGen's lip-sync model reshapes only the mouth, so the clip is your real face and movement saying the new words. It is an integration on your own account, not a built-in model: connect HeyGen (runs at HeyGen, under HeyGen's terms) or fal.ai (HeyGen's model through fal, under fal's and HeyGen's terms). With both connected you pick per clip; HeyGen is used when you don't. The finished clip is copied into your media library and the provider's copy deleted.
- **Music and sound effects**: a music bed made to the video's length and sound effects for its transitions and clicks, from a prompt, on your own ElevenLabs account. Every sound is measured (loudness in LUFS, and where it hits hardest), so an agent sets levels and timing from numbers.
- **Captions timed to the words**: every voiceover knows when each word is spoken, and a recording or video you upload can be transcribed, so captions land on the voice instead of being guessed.
- **Agent-ready**: a REST API (`/api/compositions`, `/api/series`, `/api/brand`, `/api/assets`, `/api/renders`, `/api/speech`, `/api/music`, `/api/sound-effects`, `/api/presenters`, `/api/lipsync`) and an `agent.md`, so an agent can author and render videos on its own.

## How a composition works

A composition is one HTML fragment. The root carries the canvas size and the length in seconds; timed elements get `class="clip"` plus `data-start` / `data-duration` (seconds) / `data-track-index`, and animations are registered on a paused GSAP timeline:

```html
<div id="root" data-composition-id="promo" data-duration="6.5" data-width="1920" data-height="1080">
  <img src="assets/logo.png" class="clip" data-start="0" data-duration="6" data-track-index="0" />
  <h1 id="title" class="clip" data-start="0.5" data-duration="6" data-track-index="0"
      style="position:absolute;top:48%;left:50%;color:#fff;font-size:90px">
    Introducing Northwind
  </h1>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
  <script>
    gsap.set("#title", { xPercent: -50, yPercent: -50 }); // centre it with GSAP, not CSS
    const tl = gsap.timeline({ paused: true });
    tl.from("#title", { opacity: 0, y: 40, duration: 1 }, 0.5);
    window.__timelines = { promo: tl };
  </script>
</div>
```

The editor reads those clips into the timeline automatically. The root's `data-duration` is where the render stops. On its own, HyperFrames would stop when the GSAP timeline ends (1.5 s here), so when it is missing OpenMotion fills it in from the last clip before rendering.

## Quickstart

```bash
pnpm install
pnpm dev        # UI on :5173, API on :8787, with a local SQLite database and storage
```

Hit **New video** and pick a shape (landscape, vertical or square) for a starter, edit the HTML in **Compose**, drop media in **Media**, scrub the timeline, and **Export** an MP4 when you need the file.

## Deploy

```bash
npx clawnify deploy
```

Rendering runs on Clawnify's managed render service, so a deployed app needs no local video toolchain.

Voiceovers, music, sound effects, presenters and lip sync use your own ElevenLabs, fal.ai and HeyGen accounts. On Clawnify, connect them under Integrations. Anywhere else, set `ELEVENLABS_API_KEY`, `FAL_KEY` and `HEYGEN_API_KEY`. Lip sync needs one of HeyGen or fal.ai, not both.

## Project layout

```
src/
  client/app.tsx     # UI: gallery, series, brand, composition editor, timeline, media, renders
  client/ui.tsx      # shared control recipes (buttons, dialog, empty state)
  client/starter.ts  # the starter composition (video content, not app chrome)
  client/styles.css  # design tokens: palette, type scale, elevation
  server/            # Hono API: compositions (linted), series, brand, assets, renders
  shared/brand.ts    # the brand: colour check, font names (worker, browser, tests)
agent.md             # how an AI agent authors and renders videos
```

<!-- clawnify:access:start -->
## Sign-in and access

On [Clawnify](https://clawnify.com), sign-in, access and roles are run by the platform, not written into this app: they are the code where one mistake exposes your data.

- **One sign-in for every app.** Your team signs in to Clawnify once. This app has no login page, password reset or user table of its own.
- **Private by default.** Only your workspace's members and agents can open it. Every other request is refused before it reaches the app's code. Owners can require two-factor sign-in.
- **People and roles.** Each request carries the verified person (`user(c)` from `@clawnify/app`), and `members(env)` (0.4.20 and later) lists the workspace with names, photos and roles. `hasRole(c, "admin")` keeps an action to admins on Team plans and above.
- **Public only where declared.** As shipped, every path is private. To open one to anyone, such as a form or a webhook, list it under `api.public_routes` in `clawnify.json`.

Running this app outside Clawnify? There is no sign-in in the code, so put your own in front of it. [How access works](https://docs.clawnify.com/concepts/apps/#who-can-open-your-app)
<!-- clawnify:access:end -->

## License

MIT for this app. HyperFrames is Apache-2.0.
