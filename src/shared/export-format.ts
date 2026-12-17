// What an export is rendered to. MP4 is a finished video. WebM and MOV keep
// the alpha channel: the render service's HyperFrames captures transparent
// frames for both and clears the page and root backgrounds itself, so what
// is not drawn stays see-through. That makes them graphics to lay over
// footage in a video editor (OpenVideo's overlays): WebM (VP9 with alpha) is
// small and plays in Chromium, MOV (ProRes 4444) is what desktop editors take.

export const EXPORT_FORMATS = {
  mp4: { ext: "mp4", mime: "video/mp4", label: "MP4", hint: "A finished video" },
  webm: { ext: "webm", mime: "video/webm", label: "Transparent WebM", hint: "A graphic to lay over footage" },
  mov: { ext: "mov", mime: "video/quicktime", label: "Transparent MOV", hint: "ProRes 4444, for desktop editors" },
} as const;

export type ExportFormat = keyof typeof EXPORT_FORMATS;

/** The format a request or a stored row names, or null when it names none we render. */
export function exportFormatOf(value: unknown): ExportFormat | null {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(EXPORT_FORMATS, value) ? (value as ExportFormat) : null;
}
