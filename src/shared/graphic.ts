// A graphic: a composition made to lay over someone's footage, usually asked
// for by a video editor (OpenVideo's "Add motion graphic"). It differs from a
// video in three ways, all kept here:
//
// - It has no background. The root is transparent, so a transparent export
//   (WebM or MOV) shows the shot through everything the graphic does not draw.
// - It can carry a guide: a frame of the shot it goes over, shown behind the
//   canvas in the editor's preview only. The guide is never part of the HTML,
//   so no export can include it.
// - It can carry an origin: the app and page it came from, so "Use in edit"
//   can send the finished graphic back there.
//
// The starter is VIDEO DOCUMENT content (pixels inside the user's
// composition), so its sizes are literal, like starter.ts.

/** Where a graphic was asked for: another app of the workspace, at a page. */
export interface GraphicOrigin {
  /** The app's slug, as the platform's app directory lists it. */
  app: string;
  /** The page to return to on that app, with its query. */
  path: string;
  /** What to call it on the button, e.g. the editor's project name. */
  label: string;
}

const APP_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A path on the app's own origin: one leading slash, no backslash, no whitespace or control characters. */
const APP_PATH = /^\/(?![/\\])[^\\\s\u0000-\u001f\u007f]*$/;

/** The origin a request names, or null when it is missing or not one we can send back to. */
export function graphicOriginOf(value: unknown): GraphicOrigin | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.app !== "string" || v.app.length > 63 || !APP_SLUG.test(v.app)) return null;
  if (typeof v.path !== "string" || v.path.length > 1500 || !APP_PATH.test(v.path)) return null;
  // A URL resolves "." and ".." segments, which can turn "/..//host" into "//host":
  // keep the path as it resolves, and check that again.
  const url = new URL(v.path, "https://app.invalid");
  const path = url.pathname + url.search + url.hash;
  if (url.origin !== "https://app.invalid" || !APP_PATH.test(path)) return null;
  const label = typeof v.label === "string" ? v.label.trim().slice(0, 120) : "";
  return { app: v.app, path, label };
}

/** The origin as stored (compositions.origin, JSON), or null. */
export function storedOrigin(raw: string | null | undefined): GraphicOrigin | null {
  if (!raw) return null;
  try {
    return graphicOriginOf(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * The page to return to once a graphic is ready: the origin's path with the
 * composition and the export that should land. The editor checks both against
 * the layer it linked, so a stale or foreign one changes nothing.
 */
export function returnPath(origin: GraphicOrigin, compositionId: string, renderId: number): string {
  const url = new URL(origin.path, "https://app.invalid");
  url.searchParams.set("motion_composition", compositionId);
  url.searchParams.set("motion_render", String(renderId));
  return url.pathname + url.search + url.hash;
}

const fmt = (n: number) => Number(n.toFixed(3)).toString();

/**
 * A new graphic's HTML: a transparent canvas with one label that draws on, so
 * the editor opens on something to change rather than an empty stage.
 */
export function graphicStarterHtml(width: number, height: number, seconds: number): string {
  const label = Math.round(Math.min(width, height) * 0.05);
  return `<div id="root" data-composition-id="graphic" data-start="0" data-duration="${fmt(seconds)}" data-width="${width}" data-height="${height}"
     style="width:${width}px;height:${height}px;background:transparent;position:relative;overflow:hidden;font-family:Inter,system-ui,sans-serif">
  <div id="label" class="clip" data-start="0" data-duration="${fmt(seconds)}" data-track-index="0"
       style="position:absolute;top:30%;left:50%;color:#fff8e6;font-size:${label}px;font-weight:700;white-space:nowrap;text-shadow:0 2px 8px rgba(0,0,0,.45)">
    Your label
  </div>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
  <script>
    gsap.set("#label", { xPercent: -50, yPercent: -50 });
    const tl = gsap.timeline({ paused: true });
    tl.from("#label", { opacity: 0, y: ${Math.round(label * 0.6)}, duration: 0.5 }, 0);
    window.__timelines = window.__timelines || {};
    window.__timelines["graphic"] = tl;
  </script>
</div>`;
}
