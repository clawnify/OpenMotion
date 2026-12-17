// Run: pnpm test (Node 22+).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLACEHOLDER_CSS, TEMPLATES, TEMPLATE_SECONDS, templateHtml, templateOf } from "../src/shared/templates.ts";
import { lintComposition } from "../src/server/lint.ts";
import { compositionLength } from "../src/shared/length.ts";
import { formatOf, frameOf } from "../src/shared/format.ts";
import { offBrandColors, type Brand } from "../src/shared/brand.ts";

const get = (id: string) => templateOf(id)!;

test("a template is looked up by id, and only by a known one", () => {
  assert.deepEqual(TEMPLATES.map((t) => t.id), ["avatar-demo-split", "avatar-demo-circle"]);
  assert.equal(templateOf("nope"), undefined);
  assert.equal(templateOf(undefined), undefined);
  assert.equal(new Set(TEMPLATES.map((t) => t.name)).size, TEMPLATES.length);
});

test("each template starts in its own shape, one of the app's formats", () => {
  for (const t of TEMPLATES) {
    const html = templateHtml(t);
    assert.deepEqual(frameOf(html), { width: t.width, height: t.height });
    assert.ok(formatOf(t.width, t.height), t.id);
    assert.equal(compositionLength(html), TEMPLATE_SECONDS);
  }
});

test("the split is two halves, each a pane a clip can fill, with an empty place in it", () => {
  const html = templateHtml(get("avatar-demo-split"));
  assert.match(html, /id="demo-pane" data-slot="demo" style="position:absolute;left:0;top:0;width:100%;height:50%;overflow:hidden"/);
  assert.match(html, /id="avatar-pane" data-slot="avatar" style="position:absolute;left:0;top:50%;width:100%;height:50%;overflow:hidden"/);
  assert.match(html, /<div data-placeholder="Demo recording"><\/div>\s*<\/div>\s*<div id="avatar-pane"/);
  assert.match(html, /<div data-placeholder="You"><\/div>\s*<\/div>/);
});

test("the circle is a round pane over a full-frame one, in the bottom right", () => {
  const html = templateHtml(get("avatar-demo-circle"));
  assert.match(html, /id="demo-pane" data-slot="demo" style="position:absolute;inset:0;overflow:hidden"/);
  // 34% of the short side, a margin of 4%.
  assert.match(html, /id="avatar-pane" data-slot="avatar" style="position:absolute;right:43px;bottom:43px;width:367px;height:367px;overflow:hidden;border-radius:50%;border:6px solid #f4f5f3/);
  assert.equal((html.match(/data-placeholder="/g) ?? []).length, 2);
});

test("nothing but the layout: no clips, no captions, no labels", () => {
  for (const t of TEMPLATES) {
    const html = templateHtml(t);
    assert.ok(!/<video|<audio|<img/.test(html), `${t.id} has media`);
    assert.ok(!/class="clip"/.test(html), `${t.id} has a clip`);
    assert.ok(!/AI-generated|cap-|captions|chip|kicker/i.test(html), `${t.id} has extras`);
  }
});

test("a brand sets the colours and the font, and the result stays inside it", () => {
  const brand = { background: "#14213d", text: "#fdf6e3", accent: "#fca311", secondary: null, heading_font: null, body_font: "Poppins", logo: null, notes: null } as unknown as Brand;
  for (const t of TEMPLATES) {
    const html = templateHtml(t, brand);
    assert.match(html, /background:#14213d;color:#fdf6e3;position:relative/);
    assert.match(html, /font-family:'Poppins',system-ui/);
    assert.deepEqual(offBrandColors(html, brand), [], t.id);
  }
});

test("an empty place is a bare marker: nothing in the document draws it, so an export shows nothing", async () => {
  for (const t of TEMPLATES) {
    const html = templateHtml(t);
    // Two markers, each an empty element with only its name, no style, no text.
    assert.deepEqual(html.match(/<div data-placeholder="[^"]*"><\/div>/g), ['<div data-placeholder="Demo recording"></div>', '<div data-placeholder="You"></div>'], t.id);
    assert.equal((html.match(/data-placeholder/g) ?? []).length, 2, t.id);
    // A blank template lints clean: there is nothing to report until it is filled.
    assert.deepEqual(await lintComposition(html), { errors: 0, warnings: 0, findings: [] }, t.id);
  }
});

test("the preview draws a marker only while its pane holds nothing else", () => {
  // Drawn from the marker's own attribute, in the video's text colour.
  assert.match(PLACEHOLDER_CSS, /\[data-slot\]>\[data-placeholder\]::before\{content:attr\(data-placeholder\)/);
  assert.match(PLACEHOLDER_CSS, /border:2px dashed color-mix\(in srgb,currentColor/);
  // Hidden once a clip is beside it, and !important so a box from before the
  // markers (it carries its own display:flex) is hidden too.
  assert.match(PLACEHOLDER_CSS, /\[data-slot\]>\[data-placeholder\]:not\(:only-child\)\{display:none!important\}/);
  // Every rule is scoped to a marker directly in a pane, whatever its position.
  const selectors = PLACEHOLDER_CSS.split("}").map((rule) => rule.split("{")[0].trim()).filter(Boolean);
  assert.equal(selectors.length, 3);
  assert.ok(selectors.every((sel) => sel.startsWith("[data-slot]>[data-placeholder]")), selectors.join(" | "));
  // The root sets the colour the marker inherits.
  assert.match(templateHtml(get("avatar-demo-split")), /id="root"[^>]*color:#f4f5f3/);
});
