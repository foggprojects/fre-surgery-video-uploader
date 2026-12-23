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

const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email'; // optional: shows which account is signed in
const PROFILE_SCOPE = 'https://www.googleapis.com/auth/userinfo.profile'; // optional: shows Google name & profile photo
const SCOPES = [YOUTUBE_SCOPE, GMAIL_SEND_SCOPE, EMAIL_SCOPE, PROFILE_SCOPE].join(' ');
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const SEND_PAUSE_MS = 300; // between real sends, to stay well under Gmail rate limits
const DEMO_SEND_MS = 250;
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let settings = loadSettings(window.localStorage);

// ---- Google sign-in (1-hour token kept in sessionStorage so reloads stay signed in) ----
const SESSION_TOKEN_KEY = 'fre-uploader-auth-v1';
const DEFAULT_LOGIN_HINT = 'stevenfoggmd@gmail.com';
let accessToken = null;
let tokenExpiresAt = 0;
let tokenClient = null;
let tokenClientId = '';
let startAfterSignIn = false;
let signedInEmail = ''; // from Google userinfo
let signedInName = '';
let signedInPicture = '';
let signInSeq = 0;
let afterSignIn = null; // e.g. resume "Email Everyone" after signing in

function saveSessionToken() {
  try {
    if (!accessToken) {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      return;
    }
    window.sessionStorage.setItem(
      SESSION_TOKEN_KEY,
      JSON.stringify({ accessToken, tokenExpiresAt, signedInEmail, signedInName, signedInPicture, clientId: settings.clientId }),
    );
  } catch {
    /* sessionStorage blocked; fall back to memory only */
  }
}

function restoreSessionToken() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (
      saved &&
      typeof saved.accessToken === 'string' &&
      saved.clientId === settings.clientId &&
      Number(saved.tokenExpiresAt) > Date.now() + 60_000
    ) {
      accessToken = saved.accessToken;
      tokenExpiresAt = Number(saved.tokenExpiresAt);
      signedInEmail = typeof saved.signedInEmail === 'string' ? saved.signedInEmail : '';
      signedInName = typeof saved.signedInName === 'string' ? saved.signedInName : '';
      signedInPicture = typeof saved.signedInPicture === 'string' ? saved.signedInPicture : '';
    } else {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
  } catch {
    /* ignore corrupt or blocked sessionStorage */
  }
}

restoreSessionToken();

function clearToken() {
  accessToken = null;
  tokenExpiresAt = 0;
  signedInEmail = '';
  signedInName = '';
  signedInPicture = '';
  signInSeq += 1;
  saveSessionToken();
}

function getToken() {
  if (accessToken && Date.now() < tokenExpiresAt - 60_000) return accessToken;
  if (accessToken) clearToken();
  return null;
}

/** Look up the signed-in account's email. Optional: sign-in still works if this fails. */
async function loadSignedInEmail(token, seq) {
  try {
    const res = await window.fetch(USERINFO_URL, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return;
    const data = await res.json();
    if (seq === signInSeq && accessToken === token && data && typeof data === 'object') {
      if (typeof data.email === 'string') signedInEmail = data.email;
      if (typeof data.name === 'string') signedInName = data.name;
      if (typeof data.picture === 'string' && /^https:\/\/[^/]+\.googleusercontent\.com\//.test(data.picture)) {
        signedInPicture = data.picture;
      }
      saveSessionToken();
      render();
    }
  } catch {
    /* not signed-in-email info available; keep "Signed in" */
  }
}

function requestSignIn() {
  if (!settings.clientId) {
    showMessage('Add your Google OAuth Client ID in Settings first (or turn on Demo mode).');
    $('settings-panel').open = true;
    return;
  }
  const gis = window.google && window.google.accounts && window.google.accounts.oauth2;
  if (!gis) {
    showMessage('Google sign-in did not load. Check the internet connection, or ask IT to allow accounts.google.com.');
    return;
  }
  if (!tokenClient || tokenClientId !== settings.clientId) {
    tokenClientId = settings.clientId;
    tokenClient = gis.initTokenClient({
      client_id: settings.clientId,
      scope: SCOPES,
      callback: onToken,
      error_callback: () => {
        startAfterSignIn = false;
        afterSignIn = null;
        showMessage('Google sign-in was closed or blocked. Allow pop-ups for this page and try again.');
      },
    });
  }
  tokenClient.requestAccessToken({ prompt: '', hint: signedInEmail || DEFAULT_LOGIN_HINT });
}

async function onToken(response) {
  const gis = window.google.accounts.oauth2;
  if (response.error || !response.access_token) {
    startAfterSignIn = false;
    afterSignIn = null;
    showMessage('Google sign-in failed. Please try again.');
    return;
  }
  // Only YouTube upload and Gmail send are required; the email scope is optional.
  const missing = [];
  if (!gis.hasGrantedAllScopes(response, YOUTUBE_SCOPE)) missing.push('"Manage your YouTube videos"');
  if (!gis.hasGrantedAllScopes(response, GMAIL_SEND_SCOPE)) missing.push('"Send email on your behalf"');
  if (missing.length) {
    startAfterSignIn = false;
    afterSignIn = null;
    showMessage('Permission not granted for ' + missing.join(' and ') + '. Sign in again and allow both.');
    return;
  }
  clearToken();
  accessToken = response.access_token;
  tokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
  saveSessionToken();
  showMessage('Signed in to Google.');
  await loadSignedInEmail(accessToken, signInSeq); // so confirmations can name the sending account
  if (afterSignIn) {
    const next = afterSignIn;
    afterSignIn = null;
    setTimeout(next, 0);
  }
  if (startAfterSignIn || queue.state === 'auth') {
    startAfterSignIn = false;
    queue.start();
  }
  render();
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
    clearToken();
    showMessage('Google sign-in expired. Click "Sign in again" — uploads will continue from where they stopped.');
  },
});

function addFiles(fileList) {
  const files = Array.from(fileList);
  const videos = files.filter(isVideoFile);
  // New videos always start Unlisted; Public is chosen per row on purpose.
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
    startAfterSignIn = true;
    requestSignIn();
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
    case 'needs-auth': return `Waiting for sign-in (${percent(item)}%)`;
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
    for (const [value, label] of [['unlisted', 'Unlisted'], ['public', 'Public']]) {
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
  const signedIn = Boolean(getToken());
  $('auth-status').hidden = !settings.demoMode;
  $('sign-in').hidden = settings.demoMode || signedIn;
  const pill = $('account-pill');
  pill.hidden = settings.demoMode || !signedIn;
  if (!pill.hidden) {
    $('account-name').textContent = signedInName || (signedInEmail ? signedInEmail.split('@')[0] : 'Google Account');
    $('account-email').textContent = signedInEmail || 'Signed in';
    const avatar = $('account-avatar');
    const initials = $('account-initials');
    if (signedInPicture) {
      if (avatar.src !== signedInPicture) avatar.src = signedInPicture;
      avatar.hidden = false;
      initials.hidden = true;
    } else {
      avatar.hidden = true;
      const srcLabel = signedInName || signedInEmail || 'G';
      initials.textContent = srcLabel.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || 'G';
      initials.hidden = false;
    }
  }
}

function queueStateLabel() {
  switch (queue.state) {
    case 'running': return ' — uploading…';
    case 'pausing': return ' — pausing after this chunk…';
    case 'paused': return ' — paused';
    case 'auth': return ' — waiting for Google sign-in';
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
  return signedInEmail ? ' from ' + signedInEmail : ' from the signed-in Google account';
}

function plural(n, word) {
  return n + ' ' + word + (n === 1 ? '' : 's');
}

function listLines(items) {
  const lines = items.slice(0, 20).map((i) => '• ' + i.title + ' → ' + String(i.patientEmail).trim());
  if (items.length > 20) lines.push('…and ' + (items.length - 20) + ' more');
  return lines.join('\n');
}

/** Ask for Google sign-in, then run next() once signed in. */
function signInThen(next) {
  afterSignIn = next;
  showMessage('Sign in with Google first. You will be asked to confirm before anything is sent.');
  requestSignIn();
}

function sendOne(item) {
  if (emailBatchRunning || !canSendRow(item)) return;
  if (!settings.demoMode && !getToken()) {
    signInThen(() => sendOne(item));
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
  if (!settings.demoMode && !getToken()) {
    signInThen(emailEveryone);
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
      const token = getToken();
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
      item.sendError = result.error || 'Google sign-in expired.';
      clearToken();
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
    showMessage('Sending stopped: Google sign-in expired or email permission is missing. Sign in again, then click "Email Everyone". Emails already sent stay marked Sent ✓ and will not be sent again.', 20000);
  } else if (failedCount) {
    showMessage('Sent ' + sentCount + '. ' + plural(failedCount, 'email') + ' failed — see the row for the reason. Use "Retry send" or "Email Everyone" to try again.', 15000);
  } else if (sentCount) {
    showMessage(demo
      ? 'Demo: ' + plural(sentCount, 'email') + ' marked sent. Nothing was actually sent.'
      : 'Sent ' + plural(sentCount, 'email') + (signedInEmail ? ' from ' + signedInEmail : '') + '.');
  }
}

$('email-all').addEventListener('click', emailEveryone);

// ---- Controls ----
$('demo-toggle').addEventListener('change', (e) => {
  applySettings({ ...settings, demoMode: e.target.checked });
});
$('add-demo').addEventListener('click', () => addFiles(createDemoFiles()));
$('sign-in').addEventListener('click', requestSignIn);
$('sign-out').addEventListener('click', () => {
  clearToken();
  showMessage('Signed out.');
  render();
});
$('reauth').addEventListener('click', requestSignIn);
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
// Dropping a file outside the zone should not navigate away and lose the list.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

window.addEventListener('beforeunload', (e) => {
  if (queue.loop || queue.items.some((i) => i.status === 'done' && !i.sent)) {
    e.preventDefault();
    e.returnValue = '';
  }
});

fillForm(settings);
$('demo-toggle').checked = settings.demoMode;
render();
