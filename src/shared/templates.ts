// Templates: a video that starts with its layout already set.
//
// A template is blank on purpose. It fixes the shape and where things go (two
// halves, a circle over a full frame), leaves each place empty, and the user,
// or the AI beside them, fills it: one clip or ten in a row, a voice, captions,
// whatever the video needs. Nothing here knows which media goes in or how long
// it runs. An empty place is a pane with a marker in it:
//
//   <div id="demo-pane" data-slot="demo" ...>           the pane: its size and crop
//     <div data-placeholder="Demo recording"></div>     an empty element, no look of its own
//     <video class="clip" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" ...>
//   </div>
//
// Clips go inside the pane and fill it, so the crop (a half, a circle) applies
// to every clip in it. What comes back is ordinary HTML, edited like any other
// video (agent.md, Templates).
//
// The marker is drawn by the editor's preview only (PLACEHOLDER_CSS, put in the
// preview page's head by previewDoc in server/index.ts), never by the document,
// so it cannot reach an export: the render gets the stored HTML, which has an
// empty element where the editor shows a dashed box. The preview hides the box
// once the pane holds anything else, so a place needs no clean-up when filled.
//
// The first two are taken from the avatar clip made on 2026-12-14: the demo
// above and the person below, and the person in a circle over the demo.
//
// This is VIDEO DOCUMENT content: the sizes and colours below are pixels and
// paint inside the user's composition, so they are literal (see
// .design-lint-ignore). With a brand the colours are the brand's; without one
// they are the look of the clip these were taken from.

import { brandColors, readableOn, withAlpha, type Brand } from "./brand.ts";

export type TemplateId = "avatar-demo-split" | "avatar-demo-circle";

export interface Template {
  id: TemplateId;
  name: string;
  /** One line, for the menu. */
  hint: string;
  /** The shape it starts in. */
  width: number;
  height: number;
}

export const TEMPLATES: readonly Template[] = [
  { id: "avatar-demo-split", name: "Avatar and demo, split", hint: "The demo above, you below", width: 1080, height: 1920 },
  { id: "avatar-demo-circle", name: "Avatar in a circle over a demo", hint: "The demo full frame, you in a circle", width: 1080, height: 1920 },
];

export const templateOf = (id: unknown): Template | undefined => TEMPLATES.find((t) => t.id === id);

/** The length a template starts with, until the clips put in it say otherwise. */
export const TEMPLATE_SECONDS = 10;

/**
 * What the editor's preview draws for an empty place: a dashed box saying what
 * goes there, in the video's own text colour (the root sets it), hidden as soon
 * as the pane holds another element. Editor chrome, not part of any video: it
 * is in composition pixels because the preview scales the whole stage. Only a
 * marker directly inside a pane (`data-slot`) is drawn, so a video that uses
 * the attribute for something else looks the same in the preview as in an
 * export. A document from before the marker was an empty element carries its
 * own box and styles (they win over this); the last rule still hides it once filled.
 */
export const PLACEHOLDER_CSS = `[data-slot]>[data-placeholder]{position:absolute;inset:24px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center;border:2px dashed color-mix(in srgb,currentColor 30%,transparent);border-radius:inherit;background:color-mix(in srgb,currentColor 5%,transparent);color:inherit;font:500 40px/1.2 Inter,system-ui,sans-serif}
[data-slot]>[data-placeholder]::before{content:attr(data-placeholder);opacity:.6}
[data-slot]>[data-placeholder]:not(:only-child){display:none!important}`;

const PALETTE = { bg: "#0f1115", text: "#f4f5f3" };

function palette(brand: Brand | null | undefined) {
  if (!brand || !brandColors(brand).length) return PALETTE;
  const bg = brand.background ?? "#0a0a0a";
  return { bg, text: brand.text ?? readableOn(bg) };
}

/** The template's HTML in its own shape, in the brand's colours and body font. */
export function templateHtml(t: Template, brand?: Brand | null): string {
  const { width: W, height: H } = t;
  const c = palette(brand);
  const font = brand?.body_font ? `'${brand.body_font}',` : "Inter,";
  const k = Math.min(W, H) / 1080;
  const px = (n: number) => `${Number((n * k).toFixed(3))}px`;

  // An empty place: a marker the editor's preview draws (PLACEHOLDER_CSS).
  const placeholder = (what: string) => `<div data-placeholder="${what}"></div>`;

  let panes: string;
  if (t.id === "avatar-demo-split") {
    panes = `<div id="demo-pane" data-slot="demo" style="position:absolute;left:0;top:0;width:100%;height:50%;overflow:hidden">
    ${placeholder("Demo recording")}
  </div>
  <div id="avatar-pane" data-slot="avatar" style="position:absolute;left:0;top:50%;width:100%;height:50%;overflow:hidden">
    ${placeholder("You")}
  </div>
  <div style="position:absolute;left:0;top:50%;width:100%;height:${px(2)};margin-top:${px(-1)};background:${withAlpha(c.text, 0.16)};z-index:10"></div>`;
  } else {
    const d = Math.round(Math.min(W, H) * 0.34);
    const m = Math.round(Math.min(W, H) * 0.04);
    panes = `<div id="demo-pane" data-slot="demo" style="position:absolute;inset:0;overflow:hidden">
    ${placeholder("Demo recording")}
  </div>
  <div id="avatar-pane" data-slot="avatar" style="position:absolute;right:${m}px;bottom:${m}px;width:${d}px;height:${d}px;overflow:hidden;border-radius:50%;border:${px(6)} solid ${c.text};box-shadow:0 ${px(12)} ${px(40)} rgba(0,0,0,.35);background:${c.bg};z-index:5">
    ${placeholder("You")}
  </div>`;
  }

  return `<div id="root" data-composition-id="template" data-start="0" data-duration="${TEMPLATE_SECONDS}" data-width="${W}" data-height="${H}"
     style="width:${W}px;height:${H}px;background:${c.bg};color:${c.text};position:relative;overflow:hidden;font-family:${font}system-ui,sans-serif;font-weight:500">
  ${panes}
  <script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
  <script>
    window.__timelines = window.__timelines || {};
    window.__timelines["template"] = gsap.timeline({ paused: true });
  </script>
</div>`;
}
