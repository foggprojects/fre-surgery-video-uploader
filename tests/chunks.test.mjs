import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_ALIGN,
  CHUNK_SIZE,
  chunkEnd,
  chunkRanges,
  contentRange,
  normalizeChunkSize,
  parseRangeHeader,
  probeContentRange,
} from '../js/chunks.js';

const MB = 1024 * 1024;

test('8 MB chunk size is a multiple of 256 KB', () => {
  assert.equal(CHUNK_SIZE, 8 * MB);
  assert.equal(CHUNK_ALIGN, 256 * 1024);
  assert.equal(CHUNK_SIZE % CHUNK_ALIGN, 0);
});

test('normalizeChunkSize rounds down to 256 KB alignment with a 256 KB minimum', () => {
  assert.equal(normalizeChunkSize(8 * MB), 8 * MB);
  assert.equal(normalizeChunkSize(8 * MB + 1000), 8 * MB);
  assert.equal(normalizeChunkSize(300 * 1024), 256 * 1024);
  assert.equal(normalizeChunkSize(1), 256 * 1024);
  assert.equal(normalizeChunkSize(0), 256 * 1024);
});

test('small file is a single chunk', () => {
  assert.deepEqual(chunkRanges(1000), [{ start: 0, end: 1000 }]);
  assert.equal(contentRange(0, 1000, 1000), 'bytes 0-999/1000');
});

test('exact multiple of 8 MB has no short trailing chunk', () => {
  const ranges = chunkRanges(24 * MB);
  assert.equal(ranges.length, 3);
  assert.deepEqual(ranges[2], { start: 16 * MB, end: 24 * MB });
});

test('large file: all chunks but the last are 8 MB and 256 KB aligned', () => {
  const total = 2 * 1024 * MB + 12345; // ~2 GB
  const ranges = chunkRanges(total);
  assert.equal(ranges.length, Math.ceil(total / CHUNK_SIZE));
  ranges.slice(0, -1).forEach((r) => {
    assert.equal(r.end - r.start, CHUNK_SIZE);
    assert.equal(r.start % CHUNK_ALIGN, 0);
  });
  assert.equal(ranges.at(-1).end, total);
  assert.equal(ranges.at(-1).end - ranges.at(-1).start, 12345);
});

test('chunkEnd from an arbitrary resume offset still sends a full aligned-length chunk', () => {
  assert.equal(chunkEnd(1000, 100 * MB) - 1000, CHUNK_SIZE);
  assert.equal(chunkEnd(99 * MB, 100 * MB), 100 * MB);
});

test('Content-Range headers', () => {
  assert.equal(contentRange(8 * MB, 16 * MB, 20 * MB), `bytes ${8 * MB}-${16 * MB - 1}/${20 * MB}`);
  assert.equal(probeContentRange(12345), 'bytes */12345');
});

test('parseRangeHeader returns the next offset', () => {
  assert.equal(parseRangeHeader('bytes=0-8388607'), 8 * MB);
  assert.equal(parseRangeHeader('bytes=0-0'), 1);
  assert.equal(parseRangeHeader(null), 0);
  assert.equal(parseRangeHeader(''), 0);
  assert.equal(parseRangeHeader('garbage'), 0);
});
