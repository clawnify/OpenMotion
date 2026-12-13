/** Files larger than this upload in chunks so no single request hits the
 *  platform's 100 MB body limit; smaller files take the single POST path. */
export const MULTIPART_THRESHOLD = 25 * 1024 * 1024;

/** Chunk size for R2 multipart uploads: above R2's 5 MiB minimum per non-final
 *  part and comfortably below the edge Worker's 100 MB request ceiling. */
export const PART_BYTES = 25 * 1024 * 1024;

/** Maximum accepted size for a single part PUT on the server. */
export const PART_MAX_BYTES = 50 * 1024 * 1024;

/** R2 allows up to 10,000 parts per multipart upload. */
export const MAX_PARTS = 10_000;

/** Upload keys created by uploadKey() are flat lowercase names with no slashes. */
export const SAFE_UPLOAD_KEY = /^[a-z0-9][a-z0-9.-]{0,220}$/i;

export function isSafeUploadKey(key: string): boolean {
  return SAFE_UPLOAD_KEY.test(key) && !key.includes("..");
}

export interface PartRange {
  partNumber: number;
  start: number;
  end: number;
}

/** Split `totalBytes` into 1-indexed `[start, end)` byte slices of at most `partSize`. */
export function planParts(totalBytes: number, partSize = PART_BYTES): PartRange[] {
  if (!(totalBytes > 0) || !(partSize > 0)) return [];
  const count = Math.ceil(totalBytes / partSize);
  if (count > MAX_PARTS) {
    throw new Error(`File exceeds maximum ${MAX_PARTS} parts.`);
  }
  const parts: PartRange[] = [];
  for (let i = 0; i < count; i++) {
    const start = i * partSize;
    const end = Math.min(totalBytes, start + partSize);
    parts.push({ partNumber: i + 1, start, end });
  }
  return parts;
}

const MIME_BY_EXT: Record<string, string> = {
  mov: "video/quicktime",
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
};

/** Infer a media MIME type when the browser reports empty or generic octet-stream (common for .MOV). */
export function inferMediaType(name: string, reportedType?: string): string {
  const clean = reportedType?.split(";")[0].trim();
  if (clean && clean.toLowerCase() !== "application/octet-stream") return clean;
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function formatBytes(n: number | null): string {
  if (!n) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}
