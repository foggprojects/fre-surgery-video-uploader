// DOM wiring. Uses createElement/textContent only (no HTML string injection).
// Patient email addresses typed per row stay in memory only: never stored or logged. They are sent
// only to Google's Gmail API, as the recipient of that patient's own email, when the user confirms.
import { isVideoFile, sanitizeTitle, titleFromFilename } from './filename.js';
import { itemsToCsvRows, toCsv } from './csv.js';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, sanitizeSettings } from './settings.js';
import { youtubeUrl } from './templates.js';
import { canChangeVisibility, UploadQueue } from './uploader.js';
import { sanitizeVideoVisibility } from './settings.js';
import { gmailMessage, isValidEmail, sendGmailMessage } from './gmail.js';
import { createDemoFiles, createMockYouTubeFetch } from './mock-fetch.js';
import {
  OAUTH_STATE_KEY, buildAuthUrl, hasScope, isOAuthResponseHash, parseOAuthHash, randomNonce, redirectUri, verifyState,
} from './oauth-redirect.js';

const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const YOUTUBE_READ_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly'; // optional: shows the channel name & photo
// YouTube-only scopes: Google only shows the Brand Account channel picker (e.g. "Fogg Cataract Surgery")
// when the token request asks for YouTube scopes alone, with no Gmail/profile scopes and no login hint.
const YOUTUBE_SCOPES = [YOUTUBE_SCOPE, YOUTUBE_READ_SCOPE].join(' ');
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email'; // shows which Gmail account sends
const PROFILE_SCOPE = 'https://www.googleapis.com/auth/userinfo.profile'; // shows Google name & profile photo
const GMAIL_SCOPES = [GMAIL_SEND_SCOPE, EMAIL_SCOPE, PROFILE_SCOPE].join(' ');
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true';
const SEND_PAUSE_MS = 300; // between real sends, to stay well under Gmail rate limits
const DEMO_SEND_MS = 250;
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let settings = loadSettings(window.localStorage);

// ---- Google connections (two separate 1-hour tokens, each kept in sessionStorage so reloads stay connected) ----
// YouTube: uploads, tied to whichever channel was picked (personal or Brand Account).
// Gmail: sending patient emails from the connected Gmail account.
const OLD_SESSION_TOKEN_KEY = 'fre-uploader-auth-v1'; // earlier single sign-in (YouTube + Gmail together)
const YT_SESSION_KEY = 'fre-uploader-yt-auth-v1';
const GMAIL_SESSION_KEY = 'fre-uploader-gmail-auth-v1';
const DEFAULT_LOGIN_HINT = 'stevenfoggmd@gmail.com';
const AVATAR_URL_RE = /^https:\/\/([a-z0-9-]+\.)*(googleusercontent|ggpht)\.com\//i;

const yt = { token: null, expiresAt: 0, clientId: '', title: '', handle: '', picture: '', seq: 0 };
const gm = { token: null, expiresAt: 0, clientId: '', email: '', name: '', picture: '', seq: 0 };
let navigatingForAuth = false; // true while we intentionally leave the page for Google sign-in
const QUEUE_REDIRECT_CONFIRM = 'Connecting will reload this page and clear the current video list. Connect both YouTube and Gmail before adding videos so you do not have to re-add them. Continue to Google sign-in?';

function saveConn(key, conn, meta) {
  try {
    if (!conn.token) {
      window.sessionStorage.removeItem(key);
      return;
    }
    window.sessionStorage.setItem(key, JSON.stringify({ token: conn.token, expiresAt: conn.expiresAt, clientId: conn.clientId, ...meta }));
  } catch {
    /* sessionStorage blocked; fall back to memory only */
  }
}
const saveYt = () => saveConn(YT_SESSION_KEY, yt, { title: yt.title, handle: yt.handle, picture: yt.picture });
const saveGm = () => saveConn(GMAIL_SESSION_KEY, gm, { email: gm.email, name: gm.name, picture: gm.picture });

function loadConn(key) {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (
      saved && typeof saved === 'object' &&
      typeof saved.token === 'string' &&
      saved.clientId === settings.clientId &&
      Number(saved.expiresAt) > Date.now() + 60_000
    ) return saved;
    window.sessionStorage.removeItem(key);
  } catch {
    /* ignore corrupt or blocked sessionStorage */
  }
  return null;
}
const str = (v) => (typeof v === 'string' ? v : '');
const pic = (v) => (typeof v === 'string' && AVATAR_URL_RE.test(v) ? v : '');

function restoreSessions() {
  try { window.sessionStorage.removeItem(OLD_SESSION_TOKEN_KEY); } catch { /* ignore */ }
  const y = loadConn(YT_SESSION_KEY);
  if (y) Object.assign(yt, { token: y.token, expiresAt: Number(y.expiresAt), clientId: y.clientId, title: str(y.title), handle: str(y.handle), picture: pic(y.picture) });
  const g = loadConn(GMAIL_SESSION_KEY);
  if (g) Object.assign(gm, { token: g.token, expiresAt: Number(g.expiresAt), clientId: g.clientId, email: str(g.email), name: str(g.name), picture: pic(g.picture) });
}
restoreSessions();

function clearYt() {
  Object.assign(yt, { token: null, expiresAt: 0, title: '', handle: '', picture: '' });
  yt.seq += 1;
  saveYt();
}

function clearGm() {
  Object.assign(gm, { token: null, expiresAt: 0, email: '', name: '', picture: '' });
  gm.seq += 1;
  saveGm();
}

function validToken(conn, clear) {
  if (conn.token && conn.clientId !== settings.clientId) clear();
  if (conn.token && Date.now() < conn.expiresAt - 60_000) return conn.token;
  if (conn.token) clear();
  return null;
}
/** YouTube access token for uploads (null if not connected or expired). */
function getToken() { return validToken(yt, clearYt); }
/** Gmail access token for sending (null if not connected or expired). */
function getGmailToken() { return validToken(gm, clearGm); }

function checkClientReady() {
  if (!settings.clientId) {
    showMessage('Add your Google OAuth Client ID in Settings first (or turn on Demo mode).');
    $('settings-panel').open = true;
    return false;
  }
  return true;
}

/** Look up the chosen YouTube channel's name, handle and photo. Optional: uploads work if this fails. */
async function loadChannelInfo(token, seq) {
  try {
    const res = await window.fetch(CHANNELS_URL, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return;
    const data = await res.json();
    const snip = data && Array.isArray(data.items) && data.items[0] && data.items[0].snippet;
    if (!snip || seq !== yt.seq || yt.token !== token) return;
    yt.title = str(snip.title);
    yt.handle = str(snip.customUrl);
    const th = snip.thumbnails || {};
    yt.picture = pic(th.default && th.default.url) || pic(th.medium && th.medium.url) || pic(th.high && th.high.url);
    saveYt();
    render();
  } catch {
    /* channel info unavailable; pill shows "YouTube connected" */
  }
}

/** Look up the connected Gmail account. Optional: sending still works if this fails. */
async function loadGmailProfile(token, seq) {
  try {
    const res = await window.fetch(USERINFO_URL, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return;
    const data = await res.json();
    if (seq === gm.seq && gm.token === token && data && typeof data === 'object') {
      gm.email = str(data.email);
      gm.name = str(data.name);
      gm.picture = typeof data.picture === 'string' && /^https:\/\/[^/]+\.googleusercontent\.com\//.test(data.picture) ? data.picture : '';
      saveGm();
      render();
    }
  } catch {
    /* profile info unavailable; pill shows "Gmail connected" */
  }
}

/**
 * Send this tab to Google sign-in (same-tab redirect; no popup).
 * kind: 'youtube' (YouTube-only scopes, account + Brand Account channel picker) or 'gmail'.
 */
function redirectToGoogleSignIn(kind) {
  if (!checkClientReady()) return;
  // The redirect reloads the page, which drops the in-memory video list.
  if (queue.items.length > 0 && !confirm(QUEUE_REDIRECT_CONFIRM)) return;
  const nonce = randomNonce();
  try {
    window.sessionStorage.setItem(OAUTH_STATE_KEY, JSON.stringify({ nonce, kind, ts: Date.now() }));
  } catch {
    showMessage('This browser blocked session storage, so Google sign-in cannot be verified. Allow site data for this page and try again.');
    return;
  }
  const authUrl = kind === 'youtube'
    ? buildAuthUrl({
      clientId: settings.clientId,
      redirect: redirectUri(),
      scope: YOUTUBE_SCOPES,
      state: nonce,
      // Account chooser, then the channel picker. No login hint, so Google does not skip straight to one account.
      prompt: 'select_account',
    })
    : buildAuthUrl({
      clientId: settings.clientId,
      redirect: redirectUri(),
      scope: GMAIL_SCOPES,
      state: nonce,
      loginHint: gm.email || DEFAULT_LOGIN_HINT,
    });
  navigatingForAuth = true;
  window.location.assign(authUrl);
}

const requestYouTubeSignIn = () => redirectToGoogleSignIn('youtube');
const requestGmailSignIn = () => redirectToGoogleSignIn('gmail');

function takePendingOAuthState() {
  try {
    const raw = window.sessionStorage.getItem(OAUTH_STATE_KEY);
    window.sessionStorage.removeItem(OAUTH_STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    try { window.sessionStorage.removeItem(OAUTH_STATE_KEY); } catch { /* ignore */ }
    return null;
  }
}

/** If Google sent us back with a token (or error) in the URL fragment, handle it. Returns true if handled. */
async function handleOAuthReturn() {
  if (!isOAuthResponseHash(window.location.hash)) return false;
  const resp = parseOAuthHash(window.location.hash);
  // Remove the token from the address bar and history right away.
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  const saved = takePendingOAuthState();
  const kind = verifyState(saved, resp.state);
  if (!kind) {
    showMessage('Google sign-in could not be verified (it may have expired or been started in another tab). Please connect again.', 15000);
    return true;
  }
  const label = kind === 'youtube' ? 'YouTube' : 'Gmail';
  if (resp.error) {
    showMessage(resp.error === 'access_denied'
      ? label + ' connection was cancelled or denied.'
      : label + ' connection failed (' + resp.error + '). Please try again.', 15000);
    return true;
  }
  if (!resp.accessToken) {
    showMessage(label + ' connection failed. Please try again.');
    return true;
  }
  if (kind === 'youtube') {
    if (!hasScope(resp.scope, YOUTUBE_SCOPE)) {
      showMessage('Permission not granted for "Manage your YouTube videos". Connect YouTube again and allow it.', 15000);
      return true;
    }
    clearYt();
    Object.assign(yt, {
      token: resp.accessToken,
      expiresAt: Date.now() + (resp.expiresIn || 3600) * 1000,
      clientId: settings.clientId,
    });
    saveYt();
    await loadChannelInfo(yt.token, yt.seq);
    showMessage(yt.title
      ? 'YouTube connected: ' + yt.title + (yt.handle ? ' (' + yt.handle + ')' : '') + '. Check this is the right channel before uploading.'
      : 'YouTube connected.', 12000);
  } else {
    if (!hasScope(resp.scope, GMAIL_SEND_SCOPE)) {
      showMessage('Permission not granted for "Send email on your behalf". Connect Gmail again and allow it.', 15000);
      return true;
    }
    clearGm();
    Object.assign(gm, {
      token: resp.accessToken,
      expiresAt: Date.now() + (resp.expiresIn || 3600) * 1000,
      clientId: settings.clientId,
    });
    saveGm();
    await loadGmailProfile(gm.token, gm.seq); // so confirmations can name the sending account
    showMessage(gm.email ? 'Gmail connected: ' + gm.email + '.' : 'Gmail connected.');
  }
  return true;
}

// ---- Upload queue ----
const demoFetch = createMockYouTubeFetch({ sleep, latencyMs: 350 });

const queue = new UploadQueue({
  getDeps: () =>
    settings.demoMode
      ? { demo: true, fetch: demoFetch, sleep, getToken: () => 'demo-token', readSlice: (f, s, e) => f.slice(s, e) }
      : { demo: false, fetch: (...args) => window.fetch(...args), sleep, getToken, readSlice: (f, s, e) => f.slice(s, e) },
  onChange: (item) => scheduleRender(item),
  onAuthRequired: () => {
    clearYt();
    showMessage('YouTube connection expired. Click "Reconnect YouTube" — uploads will continue from where they stopped.');
  },
});

function addFiles(fileList) {
  const files = Array.from(fileList);
  const videos = files.filter(isVideoFile);
  // New videos start Public by default; switch to Unlisted per row before uploading if needed.
  const { added, duplicates } = queue.add(videos, { description: settings.defaultDescription });
  const parts = [`Added ${added} video${added === 1 ? '' : 's'}.`];
  if (duplicates) parts.push(`Skipped ${duplicates} already in the list.`);
  if (files.length - videos.length) parts.push(`Skipped ${files.length - videos.length} non-video file(s).`);
  showMessage(parts.join(' '));
}

function startUpload() {
  if (!queue.items.some((i) => ['queued', 'paused', 'needs-auth'].includes(i.status))) {
    showMessage('Nothing to upload. Add videos first.');
    return;
  }
  if (!settings.demoMode && !getToken()) {
    showMessage('Connect YouTube first and choose the Fogg Cataract Surgery channel, then click Start upload.');
    requestYouTubeSignIn();
    return;
  }
  queue.start();
}

// ---- Rendering ----
const rows = new Map(); // item.id -> { tr, sig }
let renderPending = false;

function scheduleRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    render();
  });
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, value);
    else node[key] = value;
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

function percent(item) {
  return item.size ? Math.floor((item.bytesSent / item.size) * 100) : 0;
}

function statusText(item) {
  switch (item.status) {
    case 'queued': return 'Queued';
    case 'uploading': return `Uploading ${percent(item)}%`;
    case 'paused': return `Paused at ${percent(item)}%`;
    case 'needs-auth': return `Waiting for YouTube (${percent(item)}%)`;
    case 'done': return item.demo ? 'Done ✓ (demo)' : 'Done ✓';
    case 'failed': return `Failed: ${item.error}`;
    default: return item.status;
  }
}

function buildRow(item) {
  const tr = el('tr');
  if (item.sent) tr.className = 'sent';

  // Title (editable until the upload session is created)
  const titleCell = el('td');
  if (item.status === 'queued' && !item.sessionUrl) {
    titleCell.append(el('input', {
      type: 'text',
      class: 'title-input',
      value: item.title,
      maxLength: 100,
      'aria-label': `Title for ${item.filename}`,
      'data-focus-key': 'title',
      onchange: (e) => {
        item.title = sanitizeTitle(e.target.value) || titleFromFilename(item.filename);
        e.target.value = item.title;
      },
    }));
  } else {
    titleCell.append(el('strong', { text: item.title }));
  }
  titleCell.append(el('span', { class: 'filename', text: item.filename }));

  // Status / progress (+ Retry for failed rows, Remove for removable rows that are not done)
  const statusCell = el('td', { class: 'status' });
  const statusClass = ['status-text', item.status === 'done' ? 'status-done' : item.status === 'failed' ? 'status-failed' : ''].filter(Boolean).join(' ');
  statusCell.append(el('span', { class: statusClass, text: statusText(item) }));
  if (item.status !== 'failed') statusCell.append(el('progress', { max: 100, value: percent(item) }));
  if (item.note) statusCell.append(el('span', { class: 'note', text: item.note }));
  if (item.privacyWarning) statusCell.append(el('span', { class: 'warning note', text: item.privacyWarning }));
  const rowActions = el('div', { class: 'actions status-actions' });
  if (item.status === 'failed') {
    rowActions.append(el('button', { type: 'button', class: 'small', text: 'Retry', onclick: () => queue.retry(item.id) }));
  }
  if (item.status !== 'done' && queue.canRemove(item)) {
    rowActions.append(el('button', { type: 'button', class: 'secondary small', text: 'Remove', onclick: () => queue.remove(item.id) }));
  }
  if (rowActions.childNodes.length) statusCell.append(rowActions);

  // Visibility (per video; locked once the upload session has started)
  const visibility = sanitizeVideoVisibility(item.privacyStatus);
  const visCell = el('td', { class: 'visibility' });
  if (canChangeVisibility(item)) {
    const select = el('select', {
      class: visibility === 'public' ? 'vis-select vis-public' : 'vis-select',
      'aria-label': `Visibility for ${item.title}`,
      onchange: (e) => {
        if (!canChangeVisibility(item)) return;
        item.privacyStatus = sanitizeVideoVisibility(e.target.value);
        render();
      },
    });
    for (const [value, label] of [['public', 'Public'], ['unlisted', 'Unlisted']]) {
      select.append(el('option', { value, text: label, selected: value === visibility }));
    }
    visCell.append(select);
    if (visibility === 'public') visCell.append(el('span', { class: 'vis-note', text: 'Anyone can find this video' }));
  } else {
    visCell.append(el('span', {
      class: visibility === 'public' ? 'vis-badge vis-public' : 'vis-badge',
      text: visibility === 'public' ? 'PUBLIC' : 'Unlisted',
    }));
  }

  // Link
  const linkCell = el('td');
  if (item.videoId) {
    const url = youtubeUrl(item.videoId);
    linkCell.append(el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: url }));
  }

  // Patient email (memory only) + Send
  const emailCell = el('td', { class: 'email-cell' });
  const emailRow = el('div', { class: 'email-row' });
  const sending = item.sendState === 'sending';
  emailRow.append(el('input', {
    type: 'text', // not type=email: keeps the caret position when a row re-renders
    inputMode: 'email',
    class: 'email-input',
    value: item.patientEmail || '',
    placeholder: 'Patient email',
    autocomplete: 'off',
    spellcheck: false,
    disabled: Boolean(item.sent) || sending,
    'data-focus-key': 'email',
    'aria-label': `Patient email for ${item.title}`,
    // Stored on the item in memory only; never written to localStorage.
    // Update buttons in place so typing never rebuilds the row (keeps focus).
    oninput: (e) => {
      item.patientEmail = e.target.value;
      refreshSendControls(item);
    },
    onkeydown: (e) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return;
      const inputs = [...document.querySelectorAll('#rows input.email-input:not(:disabled)')];
      const idx = inputs.indexOf(e.target);
      if (idx === -1) return;
      const next = inputs[idx + (e.shiftKey ? -1 : 1)];
      if (!next) return;
      e.preventDefault();
      next.focus();
      next.select();
    },
  }));
  if (item.sent) {
    emailRow.append(el('span', { class: 'sent-badge', text: item.sentDemo ? 'Sent ✓ (demo)' : 'Sent ✓' }));
  } else if (sending) {
    emailRow.append(el('span', { class: 'sending-label', text: 'Sending…' }));
  } else {
    emailRow.append(el('button', {
      type: 'button',
      class: 'small send-one',
      text: item.sendState === 'failed' ? 'Retry send' : 'Send',
      disabled: !canSendRow(item) || emailBatchRunning,
      title: item.status === 'done' ? 'Send this patient their video email' : 'Available when the upload finishes',
      'aria-label': `Send email for ${item.title}`,
      onclick: () => sendOne(item),
    }));
  }
  emailCell.append(emailRow);
  if (!item.sent && item.sendState === 'failed' && item.sendError) {
    emailCell.append(el('span', { class: 'send-error', text: `Send failed: ${item.sendError}` }));
  }

  tr.append(titleCell, visCell, statusCell, linkCell, emailCell);
  return tr;
}

function rowSignature(item) {
  // patientEmail and upload percent are deliberately excluded: typing and progress ticks must not rebuild the row.
  return [item.status, item.note, item.privacyWarning, item.error, item.videoId, item.sent,
    item.sessionUrl ? 1 : 0, item.privacyStatus, item.title, item.sendState || '', item.sendError || '',
    item.sentDemo ? 1 : 0, emailBatchRunning ? 1 : 0].join('|');
}

/** Remember which field in a row has keyboard focus so a rebuild can restore it. */
function captureFocus(tr) {
  const active = document.activeElement;
  if (!active || !tr.contains(active) || !active.dataset || !active.dataset.focusKey) return null;
  let start = null;
  let end = null;
  try {
    start = active.selectionStart;
    end = active.selectionEnd;
  } catch {
    /* some input types have no selection */
  }
  return { key: active.dataset.focusKey, start, end };
}

function restoreFocus(tr, focus) {
  if (!focus) return;
  const next = tr.querySelector(`[data-focus-key="${focus.key}"]`);
  if (!next || next.disabled) return;
  next.focus({ preventScroll: true });
  if (focus.start != null && typeof next.setSelectionRange === 'function') {
    try { next.setSelectionRange(focus.start, focus.end); } catch { /* ignore */ }
  }
}

function render() {
  const tbody = $('rows');
  const ids = new Set(queue.items.map((i) => i.id));
  for (const [id, row] of rows) {
    if (!ids.has(id)) {
      row.tr.remove();
      rows.delete(id);
    }
  }
  let previous = null;
  for (const item of queue.items) {
    let row = rows.get(item.id);
    const sig = rowSignature(item);
    const pct = percent(item);
    if (!row || row.sig !== sig) {
      const tr = buildRow(item);
      if (row) {
        const focus = captureFocus(row.tr);
        row.tr.replaceWith(tr);
        restoreFocus(tr, focus);
      }
      row = { tr, sig, pct };
      rows.set(item.id, row);
    } else if (row.pct !== pct) {
      const label = row.tr.querySelector('.status-text');
      if (label) label.textContent = statusText(item);
      const bar = row.tr.querySelector('progress');
      if (bar) bar.value = pct;
      row.pct = pct;
    }
    const expectedPosition = previous ? previous.nextSibling : tbody.firstChild;
    if (row.tr !== expectedPosition) tbody.insertBefore(row.tr, expectedPosition);
    previous = row.tr;
  }

  const { total, done, fraction } = queue.stats();
  $('overall-text').textContent = `Uploaded ${done} / ${total}${queueStateLabel()}`;
  $('overall-bar').value = fraction;
  $('empty').hidden = total > 0;

  const running = queue.state === 'running';
  const resumable = queue.items.some((i) => ['queued', 'paused', 'needs-auth'].includes(i.status));
  $('start').textContent = queue.state === 'paused' || queue.state === 'auth' ? 'Resume' : 'Start upload';
  $('start').disabled = running || queue.state === 'pausing' || !resumable;
  $('pause').disabled = !running;
  $('clear-done').disabled = done === 0;
  $('clear-all').disabled = total === 0 || Boolean(queue.loop);
  $('download-csv').disabled = total === 0;
  updateEmailAllButton();
  $('demo-toggle').disabled = queue.busy;

  $('demo-banner').hidden = !settings.demoMode;
  $('auth-banner').hidden = queue.state !== 'auth';
  $('auth-status').hidden = !settings.demoMode;
  const ytOn = Boolean(getToken());
  const gmOn = Boolean(getGmailToken());
  $('yt-connect').hidden = settings.demoMode || ytOn;
  $('yt-pill').hidden = settings.demoMode || !ytOn;
  $('gmail-connect').hidden = settings.demoMode || gmOn;
  $('gmail-pill').hidden = settings.demoMode || !gmOn;
  if (ytOn) {
    $('yt-name').textContent = yt.title || 'YouTube connected';
    $('yt-sub').textContent = yt.handle ? (yt.handle.startsWith('@') ? yt.handle : '@' + yt.handle) : 'YouTube';
    setAvatar('yt-avatar', 'yt-initials', yt.picture, 'YT');
  }
  if (gmOn) {
    $('gmail-name').textContent = gm.name || (gm.email ? gm.email.split('@')[0] : 'Gmail connected');
    $('gmail-email').textContent = gm.email || 'Gmail';
    const label = gm.name || gm.email || 'G';
    setAvatar('gmail-avatar', 'gmail-initials', gm.picture,
      label.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || 'G');
  }
}

const avatarFailed = new Set();
function setAvatar(imgId, initialsId, picture, fallbackText) {
  const avatar = $(imgId);
  const initials = $(initialsId);
  if (picture && !avatarFailed.has(picture)) {
    if (avatar.getAttribute('src') !== picture) {
      avatar.onerror = () => { avatarFailed.add(picture); render(); };
      avatar.src = picture;
    }
    avatar.hidden = false;
    initials.hidden = true;
  } else {
    avatar.hidden = true;
    initials.textContent = fallbackText;
    initials.hidden = false;
  }
}

function queueStateLabel() {
  switch (queue.state) {
    case 'running': return ' — uploading…';
    case 'pausing': return ' — pausing after this chunk…';
    case 'paused': return ' — paused';
    case 'auth': return ' — waiting for YouTube connection';
    default: return '';
  }
}

let messageTimer = null;
function showMessage(text, durationMs = 8000) {
  $('message').textContent = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { $('message').textContent = ''; }, durationMs);
}

// ---- Settings form ----
const form = $('settings-form');

function updateEmailWarning(body) {
  $('email-template-warning').hidden = /\{\{\s*(LINK|VIDEO_URL)\s*\}\}/.test(body);
}

function fillForm(values) {
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (form.elements[key]) form.elements[key].value = values[key];
  }
  updateEmailWarning(values.emailBody || '');
}

function applySettings(next) {
  settings = sanitizeSettings(next);
  const saved = saveSettings(window.localStorage, settings);
  rows.forEach((row) => { row.sig = ''; });
  render();
  return saved;
}

form.elements.emailBody.addEventListener('input', (e) => updateEmailWarning(e.target.value));

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const next = { ...settings };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (form.elements[key]) next[key] = form.elements[key].value;
  }
  const saved = applySettings(next);
  fillForm(settings);
  showMessage(saved ? 'Settings saved.' : 'Settings applied, but this browser would not save them (storage blocked).');
});

$('reset-settings').addEventListener('click', () => {
  if (!confirm('Restore default email template and settings? Your Client ID will be kept.')) return;
  applySettings({ ...DEFAULT_SETTINGS, clientId: settings.clientId || DEFAULT_SETTINGS.clientId, demoMode: settings.demoMode });
  fillForm(settings);
  showMessage('Default settings restored.');
});

// ---- Sending emails (Gmail API; simulated in Demo mode) ----
let emailBatchRunning = false;

/** Ready to email: uploaded, has a link, not already sent, and a valid patient email typed in. */
function canSendRow(item) {
  return item.status === 'done' && Boolean(item.videoId) && !item.sent && item.sendState !== 'sending'
    && isValidEmail(item.patientEmail);
}

function readyToEmail() {
  return queue.items.filter(canSendRow);
}

function updateEmailAllButton() {
  const btn = $('email-all');
  const n = readyToEmail().length;
  btn.textContent = emailBatchRunning ? 'Sending emails…' : n > 0 ? 'Email Everyone (' + n + ')' : 'Email Everyone';
  btn.disabled = n === 0 || emailBatchRunning;
  $('clear-done').disabled = $('clear-done').disabled || emailBatchRunning;
  $('clear-all').disabled = $('clear-all').disabled || emailBatchRunning;
}

/** Typing in a row updates that row's Send button and Email Everyone in place (no row rebuild, focus kept). */
function refreshSendControls(item) {
  updateEmailAllButton();
  const row = rows.get(item.id);
  const btn = row && row.tr.querySelector('button.send-one');
  if (btn) btn.disabled = !canSendRow(item) || emailBatchRunning;
}

function fromText() {
  if (settings.demoMode) return '';
  return gm.email ? ' from ' + gm.email : ' from the connected Gmail account';
}

function plural(n, word) {
  return n + ' ' + word + (n === 1 ? '' : 's');
}

function listLines(items) {
  const lines = items.slice(0, 20).map((i) => '• ' + i.title + ' → ' + String(i.patientEmail).trim());
  if (items.length > 20) lines.push('…and ' + (items.length - 20) + ' more');
  return lines.join('\n');
}

/** Ask to connect Gmail. Connecting reloads the page, so the user clicks Send / Email Everyone again afterwards. */
function gmailThen() {
  showMessage('Connect Gmail first, then click Send or Email Everyone again. You will be asked to confirm before anything is sent.');
  requestGmailSignIn();
}

function sendOne(item) {
  if (emailBatchRunning || !canSendRow(item)) return;
  if (!settings.demoMode && !getGmailToken()) {
    gmailThen();
    return;
  }
  const demoNote = settings.demoMode ? '\n\nDemo mode: nothing will actually be sent.' : '';
  const to = String(item.patientEmail).trim();
  if (!confirm('Send the video email for ' + item.title + ' to ' + to + fromText() + '?' + demoNote)) return;
  if (!canSendRow(item)) return;
  runSend([item]);
}

function emailEveryone() {
  if (emailBatchRunning) return;
  const ready = readyToEmail();
  if (!ready.length) {
    showMessage('No emails are ready. Each finished video needs a valid patient email.');
    return;
  }
  if (!settings.demoMode && !getGmailToken()) {
    gmailThen();
    return;
  }
  const skipped = queue.items.filter((i) => i.status === 'done' && !i.sent && !isValidEmail(i.patientEmail)).length;
  const n = ready.length;
  let text = settings.demoMode
    ? 'Send ' + plural(n, 'demo email') + '? Nothing will actually be sent.'
    : 'Send ' + plural(n, 'cataract surgery video email') + fromText() + '?';
  text += '\n\n' + listLines(ready);
  if (skipped) {
    text += '\n\n' + plural(skipped, 'finished video') + ' with a blank or invalid email will be skipped.';
  }
  if (!confirm(text)) return;
  runSend(ready);
}

async function runSend(items) {
  emailBatchRunning = true;
  const demo = settings.demoMode;
  let sentCount = 0;
  let failedCount = 0;
  let stoppedForAuth = false;
  render();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!queue.items.includes(item) || item.sent) continue; // never send twice
    if (item.status !== 'done' || !item.videoId || !isValidEmail(item.patientEmail)) continue;
    item.sendState = 'sending';
    item.sendError = '';
    render();

    let result;
    if (demo) {
      await sleep(DEMO_SEND_MS);
      result = { ok: true, status: 200 };
    } else {
      const token = getGmailToken();
      if (!token) {
        item.sendState = '';
        stoppedForAuth = true;
        break;
      }
      const msg = gmailMessage({ subject: settings.emailSubject, body: settings.emailBody }, youtubeUrl(item.videoId));
      result = await sendGmailMessage({
        fetch: (...args) => window.fetch(...args),
        token,
        to: String(item.patientEmail).trim(),
        subject: msg.subject,
        body: msg.body,
      });
    }

    if (result.ok) {
      item.sent = true;
      item.sentDemo = demo;
      item.sendState = '';
      sentCount += 1;
    } else if (result.status === 401 || result.status === 403) {
      item.sendState = 'failed';
      item.sendError = result.error || 'Gmail connection expired.';
      clearGm();
      stoppedForAuth = true;
      render();
      break;
    } else {
      item.sendState = 'failed';
      item.sendError = result.error || 'Unknown error';
      failedCount += 1;
    }
    render();
    if (!demo && i < items.length - 1) await sleep(SEND_PAUSE_MS);
  }
  emailBatchRunning = false;
  render();
  if (stoppedForAuth) {
    showMessage('Sending stopped: Gmail connection expired or email permission is missing. Connect Gmail again, then click "Email Everyone". Emails already sent stay marked Sent ✓ and will not be sent again.', 20000);
  } else if (failedCount) {
    showMessage('Sent ' + sentCount + '. ' + plural(failedCount, 'email') + ' failed — see the row for the reason. Use "Retry send" or "Email Everyone" to try again.', 15000);
  } else if (sentCount) {
    showMessage(demo
      ? 'Demo: ' + plural(sentCount, 'email') + ' marked sent. Nothing was actually sent.'
      : 'Sent ' + plural(sentCount, 'email') + (gm.email ? ' from ' + gm.email : '') + '.');
  }
}

$('email-all').addEventListener('click', emailEveryone);

// ---- Controls ----
$('demo-toggle').addEventListener('change', (e) => {
  applySettings({ ...settings, demoMode: e.target.checked });
});
$('add-demo').addEventListener('click', () => addFiles(createDemoFiles()));
$('yt-connect').addEventListener('click', () => requestYouTubeSignIn());
$('yt-switch').addEventListener('click', () => requestYouTubeSignIn());
$('yt-sign-out').addEventListener('click', () => {
  clearYt();
  showMessage('YouTube disconnected.');
  render();
});
$('gmail-connect').addEventListener('click', () => requestGmailSignIn());
$('gmail-sign-out').addEventListener('click', () => {
  clearGm();
  showMessage('Gmail disconnected.');
  render();
});
$('reauth').addEventListener('click', () => requestYouTubeSignIn());
$('start').addEventListener('click', startUpload);
$('pause').addEventListener('click', () => queue.pause());
$('clear-done').addEventListener('click', () => {
  if (confirm('Remove completed videos from the list? Download the CSV first if you still need the links.')) queue.clearCompleted();
});
$('clear-all').addEventListener('click', () => {
  if (confirm('Remove every video from the list? Download the CSV first if you still need the links.')) queue.clearAll();
});
$('download-csv').addEventListener('click', () => {
  const csv = toCsv(itemsToCsvRows(queue.items));
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
  const a = el('a', { href: url, download: `surgery-videos-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$('file-input').addEventListener('change', (e) => {
  addFiles(e.target.files);
  e.target.value = '';
});

const dropZone = $('drop-zone');
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragging');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragging'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragging');
  addFiles(e.dataTransfer.files);
});
// Back/forward cache can restore this page after a trip to Google; re-arm the leave warning.
window.addEventListener('pageshow', () => { navigatingForAuth = false; });

// Dropping a file outside the zone should not navigate away and lose the list.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

window.addEventListener('beforeunload', (e) => {
  if (navigatingForAuth) return; // going to Google sign-in on purpose (already confirmed if there were videos)
  if (queue.loop || queue.items.some((i) => i.status === 'done' && !i.sent)) {
    e.preventDefault();
    e.returnValue = '';
  }
});

fillForm(settings);
$('demo-toggle').checked = settings.demoMode;
render();
// Returning from Google sign-in (token or error in the URL fragment).
if (isOAuthResponseHash(window.location.hash)) {
  handleOAuthReturn().then(() => render());
}
