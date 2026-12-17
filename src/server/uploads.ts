let _bucket: R2Bucket;

export function initUploads(bucket: R2Bucket) {
  _bucket = bucket;
}

/** Store a file; resolves to its size in bytes as stored. A stream must have a
 *  known length: a request body sent with a Content-Length, or a FixedLengthStream. */
export async function putUpload(
  key: string,
  data: ArrayBuffer | Uint8Array | ReadableStream,
  contentType: string,
): Promise<number> {
  const obj = await _bucket.put(key, data, { httpMetadata: { contentType } });
  return obj?.size ?? 0;
}

export async function getUpload(
  key: string,
): Promise<{ data: ReadableStream; contentType: string; size: number } | null> {
  const obj = await _bucket.get(key);
  if (!obj) return null;
  return {
    data: obj.body,
    contentType: obj.httpMetadata?.contentType || "application/octet-stream",
    size: obj.size,
  };
}

/** Byte-range read — media seeking / metadata probing need 206 responses. */
export async function getUploadRange(
  key: string,
  offset: number,
  length?: number,
): Promise<{ data: ReadableStream; contentType: string; size: number } | null> {
  const obj = await _bucket.get(key, { range: { offset, ...(length !== undefined ? { length } : {}) } });
  if (!obj) return null;
  return {
    data: obj.body,
    contentType: obj.httpMetadata?.contentType || "application/octet-stream",
    size: obj.size,
  };
}

export async function getUploadBytes(key: string): Promise<ArrayBuffer | null> {
  const obj = await _bucket.get(key);
  if (!obj) return null;
  return obj.arrayBuffer();
}

/** The object as a Blob, to send on (one copy in memory, not two). */
export async function getUploadBlob(key: string): Promise<Blob | null> {
  const obj = await _bucket.get(key);
  return obj ? obj.blob() : null;
}

export async function deleteUpload(key: string): Promise<void> {
  await _bucket.delete(key);
}

export async function createMultipartUpload(
  key: string,
  contentType: string,
): Promise<{ key: string; uploadId: string }> {
  const up = await _bucket.createMultipartUpload(key, { httpMetadata: { contentType } });
  return { key: up.key, uploadId: up.uploadId };
}

export async function uploadMultipartPart(
  key: string,
  uploadId: string,
  partNumber: number,
  data: ArrayBuffer | Uint8Array | ReadableStream,
): Promise<{ partNumber: number; etag: string }> {
  const up = _bucket.resumeMultipartUpload(key, uploadId);
  const part = await up.uploadPart(partNumber, data);
  return { partNumber: part.partNumber, etag: part.etag };
}

export async function completeMultipartUpload(
  key: string,
  uploadId: string,
  parts: { partNumber: number; etag: string }[],
): Promise<number> {
  const up = _bucket.resumeMultipartUpload(key, uploadId);
  const obj = await up.complete(parts);
  return obj.size;
}

export async function abortMultipartUpload(key: string, uploadId: string): Promise<void> {
  const up = _bucket.resumeMultipartUpload(key, uploadId);
  await up.abort();
}

/** Filesystem-safe, collision-resistant key from an original filename. */
export function makeKey(filename: string): string {
  const clean = filename
    .toLowerCase()
    .replace(/[^a-z0-9.\-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+|[.-]+$/g, "");
  return clean || "file";
}
