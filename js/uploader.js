// YouTube resumable-upload state machine + sequential upload queue.
// All I/O is injected (fetch, sleep, getToken, readSlice) so this module runs
// unchanged in the browser, in Demo Mode (mock fetch) and under `node --test`.
import { CHUNK_SIZE, chunkEnd, contentRange, parseRangeHeader, probeContentRange } from './chunks.js';
import { titleFromFilename } from './filename.js';
import { sanitizeVideoVisibility } from './settings.js';

export const UPLOAD_ENDPOINT =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

// 403 reasons that are really "slow down" and worth retrying.
const RETRYABLE_403_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

export function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

export function buildMetadata(item) {
  return {
    snippet: { title: item.title, description: item.description || '' },
    status: { privacyStatus: sanitizeVideoVisibility(item.privacyStatus) },
  };
}

export function friendlyError(status, reason, message) {
  if (reason === 'quotaExceeded') {
    return 'YouTube API daily quota used up (403 quotaExceeded). Click Retry after the quota resets (midnight Pacific time).';
  }
  if (reason === 'uploadLimitExceeded') {
    return 'This YouTube channel has reached its upload limit (403 uploadLimitExceeded). Try again later.';
  }
  if (status === 403) {
    return `YouTube refused the upload (403${reason ? ' ' + reason : ''})${message ? ': ' + message : ''}`;
  }
  if (status === 400) {
    return `YouTube rejected the video details (400${reason ? ' ' + reason : ''})${message ? ': ' + message : ''}`;
  }
  return `Upload failed (HTTP ${status}${reason ? ' ' + reason : ''})${message ? ': ' + message : ''}`;
}

async function readGoogleError(res) {
  try {
    const data = await res.json();
    const err = data && data.error;
    if (err && typeof err === 'object') {
      const reason = (Array.isArray(err.errors) && err.errors[0] && err.errors[0].reason) || '';
      return { reason: String(reason), message: String(err.message || '') };
    }
  } catch {
    /* body was not JSON */
  }
  return { reason: '', message: '' };
}

/**
 * Upload (or continue uploading) one item. Mutates item.sessionUrl,
 * item.bytesSent, item.needsProbe, item.videoId and item.note.
 *
 * Resolves to one of:
 *   { type: 'done', videoId }
 *   { type: 'paused' }            user asked to pause (checked between requests)
 *   { type: 'auth' }              no token / token rejected (401) — call again after re-auth
 *   { type: 'failed', message }   non-retryable error, or retries exhausted
 */
export async function uploadFile(item, deps) {
  const {
    fetch,
    sleep,
    getToken,
    readSlice,
    isPaused = () => false,
    onProgress = () => {},
    chunkSize = CHUNK_SIZE,
    maxRetries = 8,
    baseDelayMs = 1000,
    maxDelayMs = 64000,
    random = Math.random,
  } = deps;

  const total = item.size;
  const contentType = item.type || 'video/mp4';
  const fail = (message) => ({ type: 'failed', message });
  if (!(total > 0)) return fail('This file is empty (0 bytes).');

  let attempt = 0;
  async function backoff() {
    if (attempt >= maxRetries) return false;
    const delay =
      Math.min(maxDelayMs, baseDelayMs * 2 ** attempt) + Math.floor(random() * Math.min(1000, baseDelayMs));
    attempt += 1;
    item.note = `Connection problem — retrying in ${Math.ceil(delay / 1000)}s (attempt ${attempt} of ${maxRetries})`;
    onProgress(item);
    await sleep(delay);
    item.note = '';
    onProgress(item);
    return true;
  }
  const giveUp = () => fail(`Network problem — gave up after ${maxRetries} retries. Check the connection, then click Retry.`);

  for (;;) {
    if (isPaused()) return { type: 'paused' };
    const token = await getToken();
    if (!token) return { type: 'auth' };
    const auth = `Bearer ${token}`;

    let phase;
    let request;
    if (!item.sessionUrl) {
      phase = 'init';
      request = [
        UPLOAD_ENDPOINT,
        {
          method: 'POST',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Length': String(total),
            'X-Upload-Content-Type': contentType,
          },
          body: JSON.stringify(buildMetadata(item)),
        },
      ];
    } else if (item.needsProbe) {
      phase = 'probe';
      request = [item.sessionUrl, { method: 'PUT', headers: { Authorization: auth, 'Content-Range': probeContentRange(total) } }];
    } else {
      phase = 'chunk';
      const start = item.bytesSent;
      const end = chunkEnd(start, total, chunkSize);
      let body;
      try {
        body = await readSlice(item.file, start, end);
      } catch {
        return fail('Could not read the file. Is the USB drive still connected?');
      }
      request = [
        item.sessionUrl,
        {
          method: 'PUT',
          headers: { Authorization: auth, 'Content-Type': contentType, 'Content-Range': contentRange(start, end, total) },
          body,
        },
      ];
    }

    let res;
    try {
      res = await fetch(...request);
    } catch {
      // Network error: we no longer know what the server stored, so probe.
      if (item.sessionUrl) item.needsProbe = true;
      if (await backoff()) continue;
      return giveUp();
    }
    const status = res.status;

    if (phase === 'init' && status >= 200 && status < 300) {
      const location = res.headers.get('Location');
      if (!location) return fail('YouTube did not return an upload session URL.');
      item.sessionUrl = location;
      item.bytesSent = 0;
      item.needsProbe = false;
      continue;
    }

    if (phase !== 'init' && (status === 200 || status === 201)) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        /* handled below */
      }
      if (!data || typeof data.id !== 'string' || !data.id) {
        return fail('Upload finished but YouTube did not return a video ID.');
      }
      item.bytesSent = total;
      item.videoId = data.id;
      // Google can force uploads from unaudited API projects to private.
      const actual = data.status && data.status.privacyStatus;
      item.privacyWarning =
        actual && actual !== sanitizeVideoVisibility(item.privacyStatus)
          ? `YouTube set this video to "${actual}" instead of "${sanitizeVideoVisibility(item.privacyStatus)}". Patients may not be able to open the link — see README (API project audit).`
          : '';
      onProgress(item);
      return { type: 'done', videoId: data.id };
    }

    if (phase !== 'init' && status === 308) {
      const previous = item.bytesSent;
      item.bytesSent = Math.min(parseRangeHeader(res.headers.get('Range')), total);
      item.needsProbe = false;
      onProgress(item);
      if (phase === 'chunk') {
        if (item.bytesSent > previous) attempt = 0;
        else if (!(await backoff())) return fail('Upload is not making progress. Click Retry to try again.');
      }
      continue;
    }

    if (status === 401) {
      // Token expired/revoked. Keep sessionUrl + bytesSent so we resend the
      // exact same chunk after the user signs in again.
      return { type: 'auth' };
    }

    if (phase !== 'init' && (status === 404 || status === 410)) {
      // Upload session expired: start this file over with a new session.
      item.sessionUrl = null;
      item.bytesSent = 0;
      item.needsProbe = false;
      onProgress(item);
      if (await backoff()) continue;
      return giveUp();
    }

    const { reason, message } = await readGoogleError(res);
    if (isRetryableStatus(status) || (status === 403 && RETRYABLE_403_REASONS.has(reason))) {
      if (item.sessionUrl) item.needsProbe = true;
      if (await backoff()) continue;
      return giveUp();
    }
    return fail(friendlyError(status, reason, message));
  }
}

/**
 * Visibility can only change before the upload session is created, because the
 * privacy is sent in the videos.insert metadata when the session starts.
 */
export function canChangeVisibility(item) {
  return item.status === 'queued' && !item.sessionUrl;
}

const NEXT_STATUSES = new Set(['paused', 'needs-auth', 'queued']);

/**
 * Sequential (one-at-a-time) queue.
 * Item status: queued | uploading | paused | needs-auth | done | failed
 * Queue state: idle | running | pausing | paused | auth
 */
export class UploadQueue {
  constructor({ getDeps, onChange = () => {}, onAuthRequired = () => {}, now = () => new Date(), upload = uploadFile }) {
    this.getDeps = getDeps;
    this.onChange = onChange;
    this.onAuthRequired = onAuthRequired;
    this.now = now;
    this.upload = upload;
    this.items = [];
    this.state = 'idle';
    this.pauseRequested = false;
    this.loop = null;
    this.seq = 0;
  }

  /** Add files; skips exact duplicates (same name + size) that aren't failed. */
  add(files, defaults = {}) {
    let added = 0;
    let duplicates = 0;
    for (const file of files) {
      const dup = this.items.some((i) => i.filename === file.name && i.size === file.size && i.status !== 'failed');
      if (dup) {
        duplicates += 1;
        continue;
      }
      this.seq += 1;
      this.items.push({
        id: this.seq,
        file,
        filename: file.name,
        size: file.size,
        type: file.type || 'video/mp4',
        title: titleFromFilename(file.name),
        description: defaults.description || '',
        // Per-video visibility starts Public by default and can be changed to Unlisted per row.
        privacyStatus: 'public',
        // Typed by the user per row, kept in memory only (never written to storage).
        patientEmail: '',
        gmailOpened: false,
        demo: false,
        status: 'queued',
        bytesSent: 0,
        sessionUrl: null,
        needsProbe: false,
        videoId: null,
        error: '',
        note: '',
        privacyWarning: '',
        uploadedAt: null,
        sent: false,
      });
      added += 1;
    }
    this.onChange();
    return { added, duplicates };
  }

  get busy() {
    return this.state !== 'idle';
  }

  canRemove(item) {
    return item.status !== 'uploading';
  }

  remove(id) {
    const item = this.items.find((i) => i.id === id);
    if (!item || !this.canRemove(item)) return false;
    this.items = this.items.filter((i) => i !== item);
    this.onChange();
    return true;
  }

  clearCompleted() {
    this.items = this.items.filter((i) => i.status !== 'done');
    this.onChange();
  }

  clearAll() {
    if (this.loop) return false;
    this.items = [];
    this.state = 'idle';
    this.onChange();
    return true;
  }

  /** Re-queue a failed item; keeps its session so it resumes where it stopped. */
  retry(id) {
    const item = this.items.find((i) => i.id === id && i.status === 'failed');
    if (!item) return false;
    item.status = 'queued';
    item.error = '';
    if (item.sessionUrl) item.needsProbe = true;
    this.onChange(item);
    return true;
  }

  /** Start, resume after pause, or continue after re-auth. Resolves when the loop stops. */
  start() {
    this.pauseRequested = false;
    if (this.loop) {
      this._setState('running');
      return this.loop;
    }
    this.loop = this._run().finally(() => {
      this.loop = null;
    });
    return this.loop;
  }

  resume() {
    return this.start();
  }

  /** Pause cleanly after the chunk currently in flight. */
  pause() {
    if (!this.loop) return;
    this.pauseRequested = true;
    this._setState('pausing');
  }

  stats() {
    const total = this.items.length;
    const done = this.items.filter((i) => i.status === 'done').length;
    const failed = this.items.filter((i) => i.status === 'failed').length;
    const active = this.items.find((i) => i.status === 'uploading' || i.status === 'paused' || i.status === 'needs-auth');
    const partial = active && active.size > 0 ? active.bytesSent / active.size : 0;
    return { total, done, failed, fraction: total ? (done + failed + partial) / total : 0 };
  }

  _setState(state) {
    this.state = state;
    this.onChange();
  }

  async _run() {
    this._setState('running');
    for (;;) {
      if (this.pauseRequested) return this._setState('paused');
      const item = this.items.find((i) => NEXT_STATUSES.has(i.status));
      if (!item) return this._setState('idle');

      item.status = 'uploading';
      item.error = '';
      this.onChange(item);

      let outcome;
      try {
        const deps = this.getDeps();
        item.demo = Boolean(deps.demo);
        outcome = await this.upload(item, {
          ...deps,
          isPaused: () => this.pauseRequested,
          onProgress: () => this.onChange(item),
        });
      } catch {
        outcome = { type: 'failed', message: 'Unexpected error while uploading. Click Retry to try again.' };
      }

      item.note = '';
      if (outcome.type === 'done') {
        item.status = 'done';
        item.uploadedAt = this.now().toISOString();
      } else if (outcome.type === 'failed') {
        item.status = 'failed';
        item.error = outcome.message;
      } else if (outcome.type === 'paused') {
        item.status = 'paused';
        this.onChange(item);
        return this._setState('paused');
      } else if (outcome.type === 'auth') {
        item.status = 'needs-auth';
        this.onChange(item);
        this._setState('auth');
        this.onAuthRequired();
        return;
      }
      this.onChange(item);
    }
  }
}
