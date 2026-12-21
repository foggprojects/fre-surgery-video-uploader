import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseName, isVideoFile, sanitizeTitle, titleFromFilename } from '../js/filename.js';

test('strips .mp4 extension', () => {
  assert.equal(titleFromFilename('10428.mp4'), '10428');
});

test('strips uppercase .MP4 extension', () => {
  assert.equal(titleFromFilename('20915.MP4'), '20915');
});

test('only the last extension is removed when there are multiple dots', () => {
  assert.equal(titleFromFilename('33771.part2.mp4'), '33771.part2');
  assert.equal(titleFromFilename('10428.mp4.mp4'), '10428.mp4');
});

test('removes Windows and POSIX directory paths', () => {
  assert.equal(titleFromFilename('E:\\VIDEOS\\2024\\10428.MP4'), '10428');
  assert.equal(titleFromFilename('/media/usb/20915.mp4'), '20915');
  assert.equal(baseName('a/b\\c.mp4'), 'c.mp4');
});

test('edge cases fall back sensibly', () => {
  assert.equal(titleFromFilename('.mp4'), 'Untitled');
  assert.equal(titleFromFilename(''), 'Untitled');
  assert.equal(titleFromFilename(undefined), 'Untitled');
  assert.equal(titleFromFilename('10428'), '10428');
  assert.equal(titleFromFilename('  55512 .mp4'), '55512');
  assert.equal(titleFromFilename('<10428>.mp4'), '10428');
});

test('titles are capped at 100 characters and kept on one line', () => {
  assert.equal(titleFromFilename(`${'9'.repeat(150)}.mp4`).length, 100);
  assert.equal(sanitizeTitle('10428\n\t 20915'), '10428 20915');
});

test('isVideoFile accepts mp4 / video types and rejects others', () => {
  assert.ok(isVideoFile({ name: '10428.MP4', type: '' }));
  assert.ok(isVideoFile({ name: '10428.mov', type: 'video/quicktime' }));
  assert.ok(!isVideoFile({ name: 'notes.txt', type: 'text/plain' }));
  assert.ok(!isVideoFile(null));
});
