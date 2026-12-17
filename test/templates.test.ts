// Run: pnpm test (Node 22+).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEMPLATES, TEMPLATE_SECONDS, templateHtml, templateOf } from "../src/shared/templates.ts";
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
  assert.equal((html.match(/data-placeholder/g) ?? []).length, 2);
  assert.match(html, />Demo recording</);
  assert.match(html, />You</);
});

test("the circle is a round pane over a full-frame one, in the bottom right", () => {
  const html = templateHtml(get("avatar-demo-circle"));
  assert.match(html, /id="demo-pane" data-slot="demo" style="position:absolute;inset:0;overflow:hidden"/);
  // 34% of the short side, a margin of 4%.
  assert.match(html, /id="avatar-pane" data-slot="avatar" style="position:absolute;right:43px;bottom:43px;width:367px;height:367px;overflow:hidden;border-radius:50%;border:6px solid #f4f5f3/);
  assert.equal((html.match(/data-placeholder/g) ?? []).length, 2);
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
    assert.match(html, /background:#14213d;position:relative/);
    assert.match(html, /font-family:'Poppins',system-ui/);
    assert.deepEqual(offBrandColors(html, brand), [], t.id);
  }
});

test("a blank template says its places are empty; filled, it lints clean", async () => {
  for (const t of TEMPLATES) {
    const blank = await lintComposition(templateHtml(t));
    assert.equal(blank?.errors, 0, t.id);
    assert.deepEqual(blank?.findings.map((f) => f.code), ["template_place_empty", "template_place_empty"], t.id);
    assert.match(blank!.findings[0].message, /"Demo recording" place is still empty/);
    assert.match(blank!.findings[1].message, /"You" place is still empty/);
    assert.ok(blank!.findings.every((f) => f.severity === "warning" && f.line && f.fix), t.id);

    // The same video with the boxes taken out (a clip goes where they were).
    const filled = templateHtml(t).replace(/<div data-placeholder[^>]*>[^<]*<\/div>/g, "");
    assert.deepEqual(await lintComposition(filled), { errors: 0, warnings: 0, findings: [] }, t.id);
  }
});

test("one empty place is reported on its own line", async () => {
  const t = get("avatar-demo-split");
  const html = templateHtml(t).replace(/<div data-placeholder[^>]*>Demo recording<\/div>/, "");
  const lint = await lintComposition(html);
  assert.equal(lint?.warnings, 1);
  assert.match(lint!.findings[0].message, /"You" place/);
  assert.equal(html.split("\n")[lint!.findings[0].line! - 1].includes("data-placeholder"), true);
});
