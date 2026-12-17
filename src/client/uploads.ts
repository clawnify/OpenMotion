// Media uploads from the browser, with byte-level progress, retry, and cancel.
//
// Files up to MULTIPART_THRESHOLD go in one POST /api/assets request; larger
// files upload in R2 multipart chunks so no single request hits the edge
// Worker's 100 MB body limit. Queue state lives at module scope so navigating
// between Videos, Media, and Brand does not interrupt an active upload.

import { useSyncExternalStore } from "react";
import {
  MULTIPART_THRESHOLD,
  PART_BYTES,
  inferMediaType,
  planParts,
} from "../shared/upload-plan";

export interface UploadedAsset {
  id: string;
  key: string;
  name: string;
  content_type: string;
  size: number;
  created_at: string;
  duration?: number | null;
}

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  /** Bytes sent so far. */
  sent: number;
  /** `finishing`: all bytes are uploaded; waiting for the library record. */
  status: "uploading" | "finishing" | "failed";
  error?: string;
}

interface MultipartSession {
  key: string;
  uploadId: string;
  partSize: number;
  done: Map<number, string>;
}

interface Job extends UploadItem {
  file: File;
  contentType: string;
  durationPromise: Promise<number | null>;
  multipart?: MultipartSession;
  openAbort?: AbortController;
  xhr?: XMLHttpRequest;
}

let jobs: Job[] = [];
let snapshot: UploadItem[] = [];
const listeners = new Set<() => void>();
const arrivals = new Set<(a: UploadedAsset) => void>();

function emit() {
  snapshot = jobs.map(({ id, name, size, sent, status, error }) => ({
    id,
    name,
    size,
    sent,
    status,
    error,
  }));
  for (const fn of listeners) fn();
}

window.addEventListener("beforeunload", (e) => {
  if (jobs.some((j) => j.status !== "failed")) e.preventDefault();
});

function find(id: string): Job | undefined {
  return jobs.find((j) => j.id === id);
}

function patch(id: string, fields: Partial<Job>) {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...fields } : j));
  emit();
}

export function useUploads(): UploadItem[] {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
  );
}

/** Called with each newly saved asset row as soon as its upload finishes. */
export function onUploaded(fn: (a: UploadedAsset) => void): () => void {
  arrivals.add(fn);
  return () => arrivals.delete(fn);
}

/** Probe audio/video duration locally via <video>/<audio> metadata (3 s timeout). */
function probeDuration(file: File, contentType: string): Promise<number | null> {
  if (!/^(video|audio)\//.test(contentType)) return Promise.resolve(null);
  return new Promise((done) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement(contentType.startsWith("audio/") ? "audio" : "video");
    const finish = (d: number | null) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      done(d);
    };
    const timer = setTimeout(() => finish(null), 3000);
    el.preload = "metadata";
    el.onloadedmetadata = () => finish(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null);
    el.onerror = () => finish(null);
    el.src = url;
  });
}

function arrived(id: string, asset: UploadedAsset) {
  const job = find(id);
  jobs = jobs.filter((j) => j.id !== id);
  emit();
  for (const fn of arrivals) fn(asset);
  if (job && !asset.duration) {
    job.durationPromise.then(async (duration) => {
      if (!duration) return;
      const res = await fetch(`/api/assets/${asset.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duration }),
      }).catch(() => null);
      if (res?.ok) {
        const updated = (await res.json()) as UploadedAsset;
        for (const fn of arrivals) fn(updated);
      }
    });
  }
}

function fail(id: string, error: string) {
  if (!find(id)) return;
  patch(id, { status: "failed", error, xhr: undefined });
}

function errorMessage(status: number, bodyText: string, fileName: string): string {
  let msg: string | undefined;
  try {
    msg = (JSON.parse(bodyText) as { error?: string }).error;
  } catch {
    /* non-JSON proxy response (such as Cloudflare's 413) */
  }
  if (status === 413 && !msg) return `${fileName} is too big to upload here. Shorten or compress it.`;
  return msg || `Upload failed (${status}).`;
}

function sendXhr(
  id: string,
  method: "POST" | "PUT",
  url: string,
  body: Blob,
  contentType: string,
  onProgress: (loaded: number) => void,
): Promise<{ status: number; text: string } | { networkError: true }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable || e.loaded > 0) onProgress(e.loaded);
    };
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
    xhr.onerror = () => resolve({ networkError: true });
    xhr.onabort = () => resolve({ networkError: true });
    patch(id, { xhr });
    xhr.send(body);
  });
}

async function runSingle(id: string) {
  const job = find(id);
  if (!job) return;
  const res = await sendXhr(
    id,
    "POST",
    `/api/assets?name=${encodeURIComponent(job.name)}`,
    job.file,
    job.contentType,
    (loaded) => find(id) && patch(id, { sent: Math.min(job.size, loaded) }),
  );
  if (!find(id)) return;
  if ("networkError" in res) {
    fail(id, "The connection dropped. Retry sends it again.");
    return;
  }
  if (res.status < 200 || res.status >= 300) {
    fail(id, errorMessage(res.status, res.text, job.name));
    return;
  }
  arrived(id, JSON.parse(res.text) as UploadedAsset);
}

async function runMultipart(id: string) {
  let job = find(id);
  if (!job) return;

  if (!job.multipart) {
    const openAbort = new AbortController();
    patch(id, { openAbort });
    const open = await fetch("/api/assets/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: job.name, type: job.contentType, size: job.size }),
      signal: openAbort.signal,
    }).catch(() => null);
    patch(id, { openAbort: undefined });
    if (!open) {
      if (find(id)) fail(id, "Could not start the upload.");
      return;
    }
    if (!open.ok) {
      if (find(id)) fail(id, errorMessage(open.status, await open.text().catch(() => ""), job.name));
      return;
    }
    const created = (await open.json()) as { key: string; upload_id: string; part_size?: number };
    if (!find(id)) {
      fetch(
        `/api/assets/uploads/${encodeURIComponent(created.key)}?upload_id=${encodeURIComponent(created.upload_id)}`,
        { method: "DELETE" },
      ).catch(() => {});
      return;
    }
    patch(id, {
      multipart: {
        key: created.key,
        uploadId: created.upload_id,
        partSize: created.part_size || PART_BYTES,
        done: new Map(),
      },
    });
    job = find(id);
    if (!job?.multipart) return;
  }

  const mp = job.multipart;
  const ranges = planParts(job.size, mp.partSize);
  let completedBytes = 0;
  for (const r of ranges) {
    if (mp.done.has(r.partNumber)) completedBytes += r.end - r.start;
  }
  patch(id, { sent: completedBytes });

  for (const r of ranges) {
    if (!find(id)) return;
    if (mp.done.has(r.partNumber)) continue;
    const chunk = job.file.slice(r.start, r.end);
    const res = await sendXhr(
      id,
      "PUT",
      `/api/assets/uploads/${encodeURIComponent(mp.key)}/parts/${r.partNumber}?upload_id=${encodeURIComponent(mp.uploadId)}`,
      chunk,
      "application/octet-stream",
      (loaded) => find(id) && patch(id, { sent: Math.min(job!.size, completedBytes + loaded) }),
    );
    if (!find(id)) return;
    if ("networkError" in res) {
      fail(id, "The connection dropped. Retry picks up where it stopped.");
      return;
    }
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 404) {
        // Expired or unknown R2 upload session: clear so Retry opens a fresh one.
        patch(id, { multipart: undefined, sent: 0, xhr: undefined });
      }
      fail(id, errorMessage(res.status, res.text, job.name));
      return;
    }
    const part = JSON.parse(res.text) as { part_number: number; etag: string };
    mp.done.set(part.part_number, part.etag);
    completedBytes += r.end - r.start;
    patch(id, { sent: completedBytes, xhr: undefined });
  }

  if (!find(id)) return;
  patch(id, { status: "finishing", sent: job.size, xhr: undefined });
  const duration = await job.durationPromise;
  if (!find(id)) return;

  const parts = [...mp.done.entries()]
    .sort(([a], [b]) => a - b)
    .map(([part_number, etag]) => ({ part_number, etag }));

  const done = await fetch(`/api/assets/uploads/${encodeURIComponent(mp.key)}/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      upload_id: mp.uploadId,
      name: job.name,
      type: job.contentType,
      duration,
      parts,
    }),
  }).catch(() => null);
  if (!find(id)) return;
  if (!done?.ok) {
    if (done?.status === 404) {
      patch(id, { multipart: undefined, sent: 0, xhr: undefined });
    }
    const msg = done ? errorMessage(done.status, await done.text().catch(() => ""), job.name) : "Could not finish the upload.";
    fail(id, msg);
    return;
  }
  arrived(id, (await done.json()) as UploadedAsset);
}

function run(id: string) {
  const job = find(id);
  if (!job) return;
  patch(id, { status: "uploading", error: undefined });
  if (job.size > MULTIPART_THRESHOLD) {
    runMultipart(id);
  } else {
    runSingle(id);
  }
}

export function startUpload(files: FileList | File[] | null) {
  if (!files) return;
  for (const file of Array.from(files)) {
    const id = crypto.randomUUID();
    const contentType = inferMediaType(file.name, file.type);
    const job: Job = {
      id,
      name: file.name,
      size: file.size,
      sent: 0,
      status: "uploading",
      file,
      contentType,
      durationPromise: probeDuration(file, contentType),
    };
    jobs = [...jobs, job];
    emit();
    run(id);
  }
}

export function retryUpload(id: string) {
  const job = find(id);
  if (!job || job.status !== "failed") return;
  run(id);
}

export function cancelUpload(id: string) {
  const job = find(id);
  if (!job || job.status === "finishing") return;
  jobs = jobs.filter((j) => j.id !== id);
  emit();
  job.openAbort?.abort();
  job.xhr?.abort();
  if (job.multipart) {
    const { key, uploadId } = job.multipart;
    fetch(`/api/assets/uploads/${encodeURIComponent(key)}?upload_id=${encodeURIComponent(uploadId)}`, {
      method: "DELETE",
    }).catch(() => {});
  }
}
