// Chunking math for YouTube resumable uploads.
// Every chunk except the last must be a multiple of 256 KB.

export const CHUNK_ALIGN = 256 * 1024;
export const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB = 32 x 256 KB

/** Round a requested chunk size down to a multiple of 256 KB (minimum 256 KB). */
export function normalizeChunkSize(size) {
  const n = Math.floor(Number(size) / CHUNK_ALIGN) * CHUNK_ALIGN;
  return n >= CHUNK_ALIGN ? n : CHUNK_ALIGN;
}

/** Exclusive end byte of the chunk starting at `offset`. */
export function chunkEnd(offset, total, chunkSize = CHUNK_SIZE) {
  return Math.min(offset + normalizeChunkSize(chunkSize), total);
}

/** All [start, end) ranges for a file of `total` bytes. */
export function chunkRanges(total, chunkSize = CHUNK_SIZE) {
  const ranges = [];
  for (let start = 0; start < total; ) {
    const end = chunkEnd(start, total, chunkSize);
    ranges.push({ start, end });
    start = end;
  }
  return ranges;
}

/** Content-Range header for bytes [start, end) of `total`. */
export function contentRange(start, end, total) {
  return `bytes ${start}-${end - 1}/${total}`;
}

/** Content-Range header used to ask the server how much it has. */
export function probeContentRange(total) {
  return `bytes */${total}`;
}

/**
 * Parse the `Range: bytes=0-<last>` header from a 308 response and return the
 * next byte offset to send. Missing/invalid header means nothing was stored.
 */
export function parseRangeHeader(value) {
  const m = /bytes=(\d+)-(\d+)/.exec(String(value ?? ''));
  return m ? Number(m[2]) + 1 : 0;
}
