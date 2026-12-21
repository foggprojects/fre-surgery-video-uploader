import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, itemsToCsvRows, neutralizeFormula, toCsv } from '../js/csv.js';

test('plain values pass through', () => {
  assert.equal(csvCell('10428'), '10428');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell(42), '42');
});

test('RFC 4180 quoting for commas, quotes and newlines', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('line1\r\nline2'), '"line1\r\nline2"');
});

test('formula injection prefixes leading = + - @ tab CR with a quote', () => {
  for (const ch of ['=', '+', '-', '@', '\t']) {
    assert.equal(neutralizeFormula(`${ch}SUM(A1)`), `'${ch}SUM(A1)`);
  }
  assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
  assert.equal(csvCell('\rcmd'), `"'\rcmd"`);
  assert.equal(csvCell('-10428'), "'-10428");
  assert.equal(csvCell('10428=ok'), '10428=ok');
});

test('toCsv header, CRLF rows and item mapping', () => {
  const items = [
    { title: '10428', filename: '10428.mp4', videoId: 'abc123XYZ_-', status: 'done', uploadedAt: '2026-01-05T17:00:00.000Z' },
    { title: '=20915', filename: '20915.MP4', videoId: null, status: 'failed', uploadedAt: null },
    { title: '33771', filename: '33771.mp4', videoId: 'demo0000001', status: 'done', demo: true, uploadedAt: '2026-01-05T17:05:00.000Z' },
  ];
  const csv = toCsv(itemsToCsvRows(items));
  assert.equal(
    csv,
    'video_title,filename,youtube_url,status,uploaded_at\r\n' +
      '10428,10428.mp4,https://youtu.be/abc123XYZ_-,done,2026-01-05T17:00:00.000Z\r\n' +
      "'=20915,20915.MP4,,failed,\r\n" +
      '33771,33771.mp4,https://youtu.be/demo0000001,done (demo),2026-01-05T17:05:00.000Z\r\n',
  );
});
