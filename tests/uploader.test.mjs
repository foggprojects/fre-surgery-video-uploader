import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UPLOAD_ENDPOINT, UploadQueue, buildMetadata, uploadFile } from '../js/uploader.js';
import { createDemoFiles, createMockYouTubeFetch, DEMO_SAMPLE_FILES } from '../js/mock-fetch.js';
import { itemsToCsvRows, toCsv } from '../js/csv.js';

const KB = 1024;
const CHUNK = 256 * KB; // smallest legal chunk keeps tests fast
const SESSION = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=TEST1';

const res = (status, headers = {}, body = null) =>
  new Response(body == null ? null : JSON.stringify(body), { status, headers });
const range = (last) => res(308, { Range: `bytes=0-${last}` });
const sessionOk = () => res(200, { Location: SESSION });

/** fetch that replays a script of responses (or thrown errors) and records requests. */
function scriptedFetch(steps) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method, headers: { ...opts.headers }, body: opts.body });
    if (!steps.length) throw new Error(`unexpected request #${calls.length}`);
    const step = steps.shift();
    if (step instanceof Error) throw step;
    return step;
  };
  return { fn, calls };
}

function makeItem(size, overrides = {}) {
  return {
    id: 1,
    file: { name: '10428.mp4', size },
    filename: '10428.mp4',
    size,
    type: 'video/mp4',
    title: '10428',
    description: '',
    privacyStatus: 'unlisted',
    status: 'queued',
    bytesSent: 0,
    sessionUrl: null,
    needsProbe: false,
    videoId: null,
    error: '',
    note: '',
    ...overrides,
  };
}

function baseDeps(fetchFn, extra = {}) {
  const sleeps = [];
  const slices = [];
  return {
    sleeps,
    slices,
    deps: {
      fetch: fetchFn,
      sleep: async (ms) => { sleeps.push(ms); },
      getToken: () => 'tok1',
      readSlice: (file, start, end) => { slices.push([start, end]); return `bytes ${start}-${end}`; },
      chunkSize: CHUNK,
      random: () => 0,
      ...extra,
    },
  };
}

test('session initiation POSTs metadata with resumable headers and Bearer token', async () => {
  const { fn, calls } = scriptedFetch([sessionOk(), res(200, {}, { id: 'vid10428abc' })]);
  const { deps } = baseDeps(fn);
  const item = makeItem(1000, { description: 'Surgery video' });
  const outcome = await uploadFile(item, deps);

  assert.deepEqual(outcome, { type: 'done', videoId: 'vid10428abc' });
  const init = calls[0];
  assert.equal(init.method, 'POST');
  assert.equal(init.url, UPLOAD_ENDPOINT);
  assert.ok(init.url.includes('uploadType=resumable&part=snippet,status'));
  assert.equal(init.headers.Authorization, 'Bearer tok1');
  assert.equal(init.headers['X-Upload-Content-Length'], '1000');
  assert.equal(init.headers['X-Upload-Content-Type'], 'video/mp4');
  assert.deepEqual(JSON.parse(init.body), {
    snippet: { title: '10428', description: 'Surgery video' },
    status: { privacyStatus: 'unlisted' },
  });
  assert.equal(calls[1].url, SESSION);
  assert.equal(calls[1].headers['Content-Range'], 'bytes 0-999/1000');
});

test('warns when YouTube returns a different privacy status than requested', async () => {
  const { fn } = scriptedFetch([sessionOk(), res(200, {}, { id: 'vidPRIV0001', status: { privacyStatus: 'private' } })]);
  const item = makeItem(10);
  assert.equal((await uploadFile(item, baseDeps(fn).deps)).type, 'done');
  assert.match(item.privacyWarning, /"private" instead of "unlisted"/);

  const ok = scriptedFetch([sessionOk(), res(200, {}, { id: 'vidUNLI0001', status: { privacyStatus: 'unlisted' } })]);
  const item2 = makeItem(10);
  await uploadFile(item2, baseDeps(ok.fn).deps);
  assert.equal(item2.privacyWarning, '');
});

test('privacy status can never be public', () => {
  assert.equal(buildMetadata({ title: 't', privacyStatus: 'public' }).status.privacyStatus, 'unlisted');
  assert.equal(buildMetadata({ title: 't' }).status.privacyStatus, 'unlisted');
  assert.equal(buildMetadata({ title: 't', privacyStatus: 'private' }).status.privacyStatus, 'private');
});

test('multi-chunk upload: Content-Range per chunk, 308 Resume Incomplete, then 201 with video ID', async () => {
  const size = 600 * KB;
  const { fn, calls } = scriptedFetch([
    sessionOk(),
    range(CHUNK - 1),
    range(2 * CHUNK - 1),
    res(201, {}, { id: 'abcDEF12345' }),
  ]);
  const progress = [];
  const { deps, slices } = baseDeps(fn, { onProgress: (i) => progress.push(i.bytesSent) });
  const item = makeItem(size);
  const outcome = await uploadFile(item, deps);

  assert.deepEqual(outcome, { type: 'done', videoId: 'abcDEF12345' });
  assert.deepEqual(
    calls.slice(1).map((c) => [c.method, c.headers['Content-Range'], c.headers.Authorization]),
    [
      ['PUT', `bytes 0-${CHUNK - 1}/${size}`, 'Bearer tok1'],
      ['PUT', `bytes ${CHUNK}-${2 * CHUNK - 1}/${size}`, 'Bearer tok1'],
      ['PUT', `bytes ${2 * CHUNK}-${size - 1}/${size}`, 'Bearer tok1'],
    ],
  );
  assert.deepEqual(slices, [[0, CHUNK], [CHUNK, 2 * CHUNK], [2 * CHUNK, size]]);
  assert.deepEqual(progress, [CHUNK, 2 * CHUNK, size]);
  assert.equal(item.videoId, 'abcDEF12345');
});

test('transient 503 -> backoff, status probe, resume from server Range offset', async () => {
  const size = 2 * CHUNK;
  const { fn, calls } = scriptedFetch([
    sessionOk(),
    res(503),
    range(CHUNK - 1), // probe: server actually has the first chunk
    res(200, {}, { id: 'vid20915xyz' }),
  ]);
  const { deps, sleeps } = baseDeps(fn);
  const outcome = await uploadFile(makeItem(size), deps);

  assert.equal(outcome.type, 'done');
  assert.deepEqual(sleeps, [1000]);
  assert.equal(calls[2].method, 'PUT');
  assert.equal(calls[2].headers['Content-Range'], `bytes */${size}`);
  assert.equal(calls[2].body, undefined);
  assert.equal(calls[3].headers['Content-Range'], `bytes ${CHUNK}-${size - 1}/${size}`);
});

test('429 and network errors back off exponentially; probe with no Range restarts at byte 0', async () => {
  const size = CHUNK;
  const { fn, calls } = scriptedFetch([
    sessionOk(),
    res(429),
    res(308), // probe: nothing stored yet (no Range header)
    new TypeError('Failed to fetch'),
    res(308),
    res(500),
    res(308, { Range: 'bytes=0-99' }), // partial chunk stored -> resume at byte 100
    res(200, {}, { id: 'vid33771abc' }),
  ]);
  const { deps, sleeps } = baseDeps(fn);
  const outcome = await uploadFile(makeItem(size), deps);

  assert.equal(outcome.type, 'done');
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
  const ranges = calls.slice(1).map((c) => c.headers['Content-Range']);
  assert.deepEqual(ranges, [
    `bytes 0-${size - 1}/${size}`,
    `bytes */${size}`,
    `bytes 0-${size - 1}/${size}`,
    `bytes */${size}`,
    `bytes 0-${size - 1}/${size}`,
    `bytes */${size}`,
    `bytes 100-${size - 1}/${size}`,
  ]);
});

test('backoff delay is capped and retries are limited', async () => {
  const steps = [sessionOk()];
  for (let i = 0; i < 20; i++) steps.push(res(503), res(308));
  const { fn } = scriptedFetch(steps);
  const { deps, sleeps } = baseDeps(fn, { maxRetries: 5, baseDelayMs: 1000, maxDelayMs: 8000 });
  const item = makeItem(CHUNK);
  const outcome = await uploadFile(item, deps);

  assert.equal(outcome.type, 'failed');
  assert.match(outcome.message, /gave up after 5 retries/);
  assert.deepEqual(sleeps, [1000, 2000, 4000, 8000, 8000]);
});

test('transient failure during session initiation retries the POST', async () => {
  const { fn, calls } = scriptedFetch([res(502), sessionOk(), res(200, {}, { id: 'vidAAAAAAAA' })]);
  const { deps, sleeps } = baseDeps(fn);
  const outcome = await uploadFile(makeItem(10), deps);
  assert.equal(outcome.type, 'done');
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'POST', 'PUT']);
  assert.deepEqual(sleeps, [1000]);
});

test('non-retryable errors fail with a readable message (403 quotaExceeded, 400)', async () => {
  const quota = res(403, {}, { error: { code: 403, message: 'quota', errors: [{ reason: 'quotaExceeded' }] } });
  let { fn, calls } = scriptedFetch([quota]);
  let outcome = await uploadFile(makeItem(10), baseDeps(fn).deps);
  assert.equal(outcome.type, 'failed');
  assert.match(outcome.message, /quota/i);
  assert.equal(calls.length, 1);

  ({ fn, calls } = scriptedFetch([res(400, {}, { error: { message: 'Invalid title', errors: [{ reason: 'invalidTitle' }] } })]));
  outcome = await uploadFile(makeItem(10), baseDeps(fn).deps);
  assert.equal(outcome.type, 'failed');
  assert.match(outcome.message, /400 invalidTitle.*Invalid title/);
  assert.equal(calls.length, 1);
});

test('403 rateLimitExceeded is treated as transient', async () => {
  const { fn } = scriptedFetch([
    res(403, {}, { error: { errors: [{ reason: 'rateLimitExceeded' }] } }),
    sessionOk(),
    res(200, {}, { id: 'vidBBBBBBBB' }),
  ]);
  const { deps, sleeps } = baseDeps(fn);
  assert.equal((await uploadFile(makeItem(10), deps)).type, 'done');
  assert.deepEqual(sleeps, [1000]);
});

test('expired upload session (404) starts the file over with a new session', async () => {
  const { fn, calls } = scriptedFetch([sessionOk(), res(404), sessionOk(), res(200, {}, { id: 'vidCCCCCCCC' })]);
  const { deps } = baseDeps(fn);
  assert.equal((await uploadFile(makeItem(10), deps)).type, 'done');
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'PUT', 'POST', 'PUT']);
});

test('empty files and unreadable files fail without hanging', async () => {
  const { fn, calls } = scriptedFetch([sessionOk()]);
  assert.equal((await uploadFile(makeItem(0), baseDeps(fn).deps)).type, 'failed');
  assert.equal(calls.length, 0);
  const { deps } = baseDeps(fn, { readSlice: () => { throw new Error('gone'); } });
  const outcome = await uploadFile(makeItem(10), deps);
  assert.equal(outcome.type, 'failed');
  assert.match(outcome.message, /USB/);
});

test('missing token returns auth without making a request', async () => {
  const { fn, calls } = scriptedFetch([]);
  const outcome = await uploadFile(makeItem(10), baseDeps(fn, { getToken: () => null }).deps);
  assert.deepEqual(outcome, { type: 'auth' });
  assert.equal(calls.length, 0);
});

// ---------- Queue ----------

function file(name, size) {
  return { name, size, type: 'video/mp4' };
}

test('401 mid-batch pauses for re-auth, then resumes the exact interrupted chunk with the new token', async () => {
  const size = 2 * CHUNK;
  const { fn, calls } = scriptedFetch([
    sessionOk(),
    range(CHUNK - 1),
    res(401),
    // after re-auth:
    res(200, {}, { id: 'vidFIRST001' }),
    sessionOk(),
    res(200, {}, { id: 'vidSECOND02' }),
  ]);
  let token = 'tok1';
  let authPrompts = 0;
  const { deps } = baseDeps(fn, { getToken: () => token });
  const queue = new UploadQueue({ getDeps: () => deps, onAuthRequired: () => { authPrompts += 1; } });
  queue.add([file('10428.mp4', size), file('20915.mp4', 10)]);

  await queue.start();
  assert.equal(queue.state, 'auth');
  assert.equal(authPrompts, 1);
  const [first, second] = queue.items;
  assert.equal(first.status, 'needs-auth');
  assert.equal(first.bytesSent, CHUNK);
  assert.equal(second.status, 'queued');
  assert.equal(calls.length, 3);

  token = 'tok2';
  await queue.resume();
  assert.equal(queue.state, 'idle');
  assert.equal(calls[3].method, 'PUT');
  assert.equal(calls[3].url, SESSION);
  assert.equal(calls[3].headers['Content-Range'], `bytes ${CHUNK}-${size - 1}/${size}`);
  assert.equal(calls[3].headers.Authorization, 'Bearer tok2');
  assert.deepEqual(queue.items.map((i) => [i.status, i.videoId]), [['done', 'vidFIRST001'], ['done', 'vidSECOND02']]);
});

test('user pause stops cleanly between chunks; resume continues from the exact byte offset, one file at a time', async () => {
  const mock = createMockYouTubeFetch();
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push(opts.headers['Content-Range'] || opts.method);
    return mock(url, opts);
  };
  let active = 0;
  let maxActive = 0;
  const trackingUpload = async (item, deps) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      return await uploadFile(item, deps);
    } finally {
      active -= 1;
    }
  };
  const { deps } = baseDeps(fetchFn);
  let queue;
  let pausedOnce = false;
  queue = new UploadQueue({
    getDeps: () => deps,
    upload: trackingUpload,
    onChange: () => {
      const first = queue && queue.items[0];
      if (!pausedOnce && first && first.bytesSent === 2 * CHUNK) {
        pausedOnce = true;
        queue.pause();
      }
    },
    now: () => new Date('2026-01-05T17:00:00Z'),
  });
  const size = 5 * CHUNK + 123;
  queue.add([file('10428.mp4', size), file('20915.mp4', 3 * CHUNK), file('33771.mp4', 100)]);

  await queue.start();
  assert.equal(queue.state, 'paused');
  const [first, second, third] = queue.items;
  assert.equal(first.status, 'paused');
  assert.equal(first.bytesSent, 2 * CHUNK);
  assert.equal(second.status, 'queued');
  assert.equal(second.bytesSent, 0);
  const callsBeforeResume = calls.length;

  await queue.resume();
  assert.equal(queue.state, 'idle');
  assert.equal(calls[callsBeforeResume], `bytes ${2 * CHUNK}-${3 * CHUNK - 1}/${size}`);
  assert.deepEqual([first.status, second.status, third.status], ['done', 'done', 'done']);
  assert.equal(maxActive, 1, 'never more than one upload at a time');
  assert.equal(first.uploadedAt, '2026-01-05T17:00:00.000Z');
  assert.deepEqual(queue.stats(), { total: 3, done: 3, failed: 0, fraction: 1 });
  // second file's requests all come after the first file finished
  const firstFinal = calls.indexOf(`bytes ${5 * CHUNK}-${size - 1}/${size}`);
  const secondFirstChunk = calls.indexOf(`bytes 0-${CHUNK - 1}/${3 * CHUNK}`);
  assert.ok(firstFinal < secondFirstChunk);
});

test('pause then immediate resume while a chunk is in flight keeps running', async () => {
  const { deps } = baseDeps(createMockYouTubeFetch());
  const queue = new UploadQueue({ getDeps: () => deps });
  queue.add([file('10428.mp4', 3 * CHUNK)]);
  const run = queue.start();
  queue.pause();
  assert.equal(queue.state, 'pausing');
  queue.resume();
  assert.equal(queue.state, 'running');
  await run;
  assert.equal(queue.state, 'idle');
  assert.equal(queue.items[0].status, 'done');
});

test('non-retryable failure marks the row failed and continues with the next file; retry resumes', async () => {
  const { fn, calls } = scriptedFetch([
    res(403, {}, { error: { errors: [{ reason: 'quotaExceeded' }] } }),
    sessionOk(),
    res(200, {}, { id: 'vidSECOND02' }),
    // retry of first:
    sessionOk(),
    res(200, {}, { id: 'vidFIRST001' }),
  ]);
  const { deps } = baseDeps(fn);
  const queue = new UploadQueue({ getDeps: () => deps });
  queue.add([file('10428.mp4', 10), file('20915.mp4', 10)]);
  await queue.start();
  const [first, second] = queue.items;
  assert.equal(first.status, 'failed');
  assert.match(first.error, /quota/i);
  assert.equal(second.status, 'done');

  assert.equal(queue.retry(first.id), true);
  await queue.start();
  assert.equal(first.status, 'done');
  assert.equal(first.videoId, 'vidFIRST001');
  assert.equal(calls.length, 5);
});

test('queue add / remove / clear completed / clear all and duplicate skipping', async () => {
  const { deps } = baseDeps(createMockYouTubeFetch());
  const queue = new UploadQueue({ getDeps: () => deps });
  const result = queue.add([file('10428.mp4', 10), file('20915.MP4', 10), file('10428.mp4', 10)], {
    description: 'desc',
    privacyStatus: 'public',
  });
  assert.deepEqual(result, { added: 2, duplicates: 1 });
  assert.deepEqual(queue.items.map((i) => i.title), ['10428', '20915']);
  assert.equal(queue.items[0].privacyStatus, 'unlisted');
  assert.equal(queue.items[0].description, 'desc');

  queue.add([file('33771.mp4', 10)]);
  assert.equal(queue.remove(queue.items[2].id), true);
  assert.equal(queue.items.length, 2);

  queue.items[1].title = '20915-edited';
  await queue.start();
  assert.equal(queue.items[1].status, 'done');
  queue.add([file('44120.mp4', 10)]);
  queue.clearCompleted();
  assert.deepEqual(queue.items.map((i) => i.filename), ['44120.mp4']);
  assert.equal(queue.clearAll(), true);
  assert.equal(queue.items.length, 0);
});

test('Demo Mode: mock YouTube server drives the full flow with synthetic numeric files', async () => {
  const mockFetch = createMockYouTubeFetch({ sleep: async () => {} });
  const demoDeps = {
    demo: true,
    fetch: mockFetch,
    sleep: async () => {},
    getToken: () => 'demo-token',
    readSlice: (f, s, e) => f.slice(s, e),
  };
  const progress = new Map();
  let queue;
  queue = new UploadQueue({
    getDeps: () => demoDeps,
    onChange: (item) => {
      if (item) progress.set(item.filename, (progress.get(item.filename) || 0) + 1);
    },
  });
  const files = createDemoFiles();
  assert.deepEqual(files.map((f) => f.name), ['10428.mp4', '20915.mp4', '33771.mp4']);
  assert.deepEqual(files.map((f) => f.size), DEMO_SAMPLE_FILES.map((f) => f.size));
  queue.add(files);
  await queue.start();

  assert.deepEqual(queue.items.map((i) => i.status), ['done', 'done', 'done']);
  assert.deepEqual(queue.items.map((i) => i.videoId), ['demo0000001', 'demo0000002', 'demo0000003']);
  assert.ok(queue.items.every((i) => i.demo && i.videoId.length === 11));
  // 52 MB / 8 MB = 7 chunks -> several progress updates
  assert.ok(progress.get('10428.mp4') >= 7);
  const csv = toCsv(itemsToCsvRows(queue.items));
  assert.match(csv, /^10428,10428\.mp4,https:\/\/youtu\.be\/demo0000001,done \(demo\),/m);
});

test('mock server enforces auth, offsets and probing like the real API', async () => {
  const mock = createMockYouTubeFetch();
  assert.equal((await mock(UPLOAD_ENDPOINT, { method: 'POST', headers: {} })).status, 401);
  const init = await mock(UPLOAD_ENDPOINT, {
    method: 'POST',
    headers: { Authorization: 'Bearer x', 'X-Upload-Content-Length': '1000' },
  });
  const url = init.headers.get('Location');
  const put = (cr) => mock(url, { method: 'PUT', headers: { Authorization: 'Bearer x', 'Content-Range': cr } });
  const probe0 = await put('bytes */1000');
  assert.equal(probe0.status, 308);
  assert.equal(probe0.headers.get('Range'), null);
  assert.equal((await put('bytes 0-499/1000')).headers.get('Range'), 'bytes=0-499');
  assert.equal((await put('bytes 0-499/1000')).headers.get('Range'), 'bytes=0-499', 'wrong offset is not accepted');
  const done = await put('bytes 500-999/1000');
  assert.equal(done.status, 200);
  assert.equal((await done.json()).id, 'demo0000001');
});
