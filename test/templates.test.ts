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

const placesOf = (html: string) => (html.match(/data-placeholder/g) ?? []).length;

test("a blank template says its places are empty; filled, it lints clean", async () => {
  for (const t of TEMPLATES) {
    const html = templateHtml(t);
    const blank = await lintComposition(html);
    assert.equal(blank?.errors, 0, t.id);
    assert.deepEqual(blank?.findings.map((f) => f.code), Array(placesOf(html)).fill("template_place_empty"), t.id);
    assert.match(blank!.findings[0].message, /"Demo recording" place is still empty/);
    assert.match(blank!.findings[1].message, /"You" place is still empty/);
    assert.ok(blank!.findings.every((f) => f.severity === "warning" && f.line && f.fix), t.id);

    // The same video with the boxes taken out (a clip goes where they were).
    const filled = html.replace(/<div data-placeholder[^>]*>[^<]*<\/div>/g, "");
    assert.deepEqual(await lintComposition(filled), { errors: 0, warnings: 0, findings: [] }, t.id);
  }
});

test("one empty place is reported on its own line", async () => {
  const html = templateHtml(get("avatar-demo-split")).replace(/<div data-placeholder[^>]*>Demo recording<\/div>/, "");
  const lint = await lintComposition(html);
  assert.equal(lint?.warnings, 1);
  assert.match(lint!.findings[0].message, /"You" place/);
  assert.equal(html.split("\n")[lint!.findings[0].line! - 1].includes("data-placeholder"), true);
});

test("a placeholder is found whatever is inside it, and a longer attribute name is not one", async () => {
  const base = templateHtml(get("avatar-demo-split"));
  const box = /<div data-placeholder[^>]*>Demo recording<\/div>/;
  const style = base.match(box)![0].match(/style="[^"]*"/)![0];
  const messages = async (html: string) => (await lintComposition(html))!.findings.filter((f) => f.code === "template_place_empty").map((f) => f.message);

  // Markup inside the box, and a ">" in an attribute value.
  assert.match((await messages(base.replace(box, `<div data-placeholder ${style}><span>Demo <b>recording</b></span></div>`)))[0], /"Demo recording" place/);
  assert.equal((await messages(base.replace(box, `<div data-placeholder data-hint="a>b" ${style}>Demo recording</div>`))).length, 2);
  // No text at all: still reported, without an empty name.
  assert.equal((await messages(base.replace(box, `<div data-placeholder ${style}></div>`)))[0], "A place is still empty: its placeholder box would be in the exported video.");
  // data-placeholder-hint is somebody else's attribute.
  assert.equal((await messages(base.replace(box, `<div data-placeholder-hint="x" ${style}>Demo recording</div>`))).length, 1);
});

test("a hostile document is checked in a single pass", async () => {
  // No closing ">" at all: one scan, not one per "<div".
  let started = Date.now();
  await lintComposition("<div ".repeat(40_000));
  assert.ok(Date.now() - started < 2_000, `unclosed tags took ${Date.now() - started} ms`);

  // Tens of thousands of boxes: the line of each is counted once, not from the
  // top. HyperFrames' own lint is slow on a document this size, so compare with
  // the same document without the attribute: the rule must add next to nothing.
  const time = async (html: string) => {
    started = Date.now();
    const lint = await lintComposition(html);
    return { ms: Date.now() - started, lint };
  };
  const plain = await time("<div>x</div>\n".repeat(20_000));
  const boxes = await time("<div data-placeholder>x</div>\n".repeat(20_000));
  assert.ok(boxes.ms < plain.ms + 1_500, `20000 boxes took ${boxes.ms} ms, the same document without them ${plain.ms} ms`);
  assert.equal(boxes.lint!.warnings - plain.lint!.warnings, 20_000);
  const ours = boxes.lint!.findings.filter((f) => f.code === "template_place_empty");
  assert.deepEqual(ours.slice(0, 3).map((f) => f.line), [1, 2, 3]);
});

test("a tag with no inside does not borrow the text after it", async () => {
  const html = '<div id="root" data-composition-id="x" data-start="0" data-duration="3" data-width="100" data-height="100"><img data-placeholder src="a.png"><div>Intro title</div></div>';
  const messages = (await lintComposition(html))!.findings.filter((f) => f.code === "template_place_empty").map((f) => f.message);
  assert.deepEqual(messages, ["A place is still empty: its placeholder box would be in the exported video."]);

  // And no closing tag near: the text that follows is not its name.
  const unclosed = '<div id="root" data-composition-id="x" data-start="0" data-duration="3" data-width="100" data-height="100"><div data-placeholder><p>Intro title</p>';
  const far = (await lintComposition(unclosed))!.findings.find((f) => f.code === "template_place_empty");
  assert.match(far!.message, /^A place is still empty/);
});
