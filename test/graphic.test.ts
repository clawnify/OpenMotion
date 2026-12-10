import { test } from "node:test";
import assert from "node:assert/strict";
import { graphicOriginOf, graphicStarterHtml, returnPath, storedOrigin } from "../src/shared/graphic.ts";
import { exportFormatOf } from "../src/shared/export-format.ts";
import { compositionLength } from "../src/shared/length.ts";

test("an origin names an app by its slug and a page on it", () => {
  assert.deepEqual(graphicOriginOf({ app: "open-video", path: "/edits/p1?graphic=g1", label: " Board Off " }), {
    app: "open-video",
    path: "/edits/p1?graphic=g1",
    label: "Board Off",
  });
  assert.deepEqual(graphicOriginOf({ app: "open-video", path: "/" }), { app: "open-video", path: "/", label: "" });
});

test("an origin that could send someone elsewhere is refused", () => {
  for (const bad of [
    null,
    "open-video",
    { app: "Open-Video", path: "/" },
    { app: "open/video", path: "/" },
    { app: "open-video", path: "https://evil.example/" },
    { app: "open-video", path: "//evil.example/" },
    { app: "open-video", path: "/\\evil.example" },
    { app: "open-video", path: "edits/p1" },
    { app: "open-video", path: "/a b" },
    { app: "open-video", path: "/" + "a".repeat(1500) },
    { app: "open-video", path: "/..//evil.example" },
    { app: "open-video", path: "/.//evil.example" },
    { app: "open-video", path: "/%2e%2e//evil.example" },
  ]) {
    assert.equal(graphicOriginOf(bad), null, JSON.stringify(bad));
  }
  assert.equal(storedOrigin("{not json"), null);
  assert.equal(storedOrigin(null), null);
});

test("the way back keeps the page's own query and adds what landed", () => {
  const path = returnPath({ app: "open-video", path: "/edits/p1?graphic=g1", label: "" }, "c-1", 42);
  assert.equal(path, "/edits/p1?graphic=g1&motion_composition=c-1&motion_render=42");
});

test("a new graphic is a transparent canvas of the asked size and length", () => {
  const html = graphicStarterHtml(1080, 1920, 2.5);
  assert.match(html, /data-width="1080" data-height="1920"/);
  assert.match(html, /background:transparent/);
  assert.equal(compositionLength(html), 2.5);
});

test("formats: mp4, webm and mov, nothing else", () => {
  assert.equal(exportFormatOf("webm"), "webm");
  assert.equal(exportFormatOf("mov"), "mov");
  assert.equal(exportFormatOf("gif"), null);
  assert.equal(exportFormatOf("toString"), null);
  assert.equal(exportFormatOf(undefined), null);
});
