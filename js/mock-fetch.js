// Demo Mode: a fake YouTube resumable-upload server behind a fetch-compatible
// function. The real uploader state machine runs against it, so Demo Mode
// exercises the same queue, progress, pause/resume and send tools.
import { UPLOAD_ENDPOINT } from './uploader.js';

export const DEMO_SAMPLE_FILES = [
  { name: '10428.mp4', size: 52 * 1024 * 1024 },
  { name: '20915.mp4', size: 87 * 1024 * 1024 },
  { name: '33771.mp4', size: 31 * 1024 * 1024 },
];

/** Synthetic file-like objects (no real video data). */
export function createDemoFiles() {
  return DEMO_SAMPLE_FILES.map(({ name, size }) => ({
    name,
    size,
    type: 'video/mp4',
    slice: () => new Blob([]),
  }));
}

function header(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? null : headers[key];
}

export function createMockYouTubeFetch({ sleep, latencyMs = 300 } = {}) {
  const sessions = new Map();
  let sessionSeq = 0;
  let videoSeq = 0;

  const rangeResponse = (received) =>
    new Response(null, { status: 308, headers: received > 0 ? { Range: `bytes=0-${received - 1}` } : {} });

  return async function mockFetch(url, options = {}) {
    if (sleep) await sleep(latencyMs);
    const method = String(options.method || 'GET').toUpperCase();
    if (!String(header(options.headers, 'Authorization') || '').startsWith('Bearer ')) {
      return new Response(null, { status: 401 });
    }

    if (method === 'POST' && url === UPLOAD_ENDPOINT) {
      const total = Number(header(options.headers, 'X-Upload-Content-Length'));
      sessionSeq += 1;
      const id = `demo${sessionSeq}`;
      sessions.set(id, { total, received: 0 });
      return new Response(null, {
        status: 200,
        headers: { Location: `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=${id}` },
      });
    }

    if (method === 'PUT') {
      const session = sessions.get(new URL(url).searchParams.get('upload_id'));
      if (!session) return new Response(null, { status: 404 });
      const range = String(header(options.headers, 'Content-Range') || '');

      if (/^bytes \*\/\d+$/.test(range)) return rangeResponse(session.received);

      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (!m || Number(m[1]) !== session.received) return rangeResponse(session.received);
      session.received = Number(m[2]) + 1;
      if (session.received < session.total) return rangeResponse(session.received);

      videoSeq += 1;
      const id = `demo${String(videoSeq).padStart(7, '0')}`; // 11 chars, like a real ID
      return new Response(JSON.stringify({ id, kind: 'youtube#video' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(null, { status: 400 });
  };
}
