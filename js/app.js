// DOM wiring. Uses createElement/textContent only (no HTML string injection).
// Nothing patient-identifying is ever entered, stored or logged.
import { isVideoFile, sanitizeTitle, titleFromFilename } from './filename.js';
import { itemsToCsvRows, toCsv } from './csv.js';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, sanitizeSettings } from './settings.js';
import { patientMessages, youtubeUrl } from './templates.js';
import { UploadQueue } from './uploader.js';
import { createDemoFiles, createMockYouTubeFetch } from './mock-fetch.js';

const SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let settings = loadSettings(window.localStorage);

// ---- Google sign-in (token kept in memory only) ----
let accessToken = null;
let tokenExpiresAt = 0;
let tokenClient = null;
let tokenClientId = '';
let startAfterSignIn = false;

function getToken() {
  return accessToken && Date.now() < tokenExpiresAt - 60_000 ? accessToken : null;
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
      scope: SCOPE,
      callback: onToken,
      error_callback: () => {
        startAfterSignIn = false;
        showMessage('Google sign-in was closed or blocked. Allow pop-ups for this page and try again.');
      },
    });
  }
  tokenClient.requestAccessToken({ prompt: '' });
}

function onToken(response) {
  const gis = window.google.accounts.oauth2;
  if (response.error || !response.access_token) {
    startAfterSignIn = false;
    showMessage('Google sign-in failed. Please try again.');
    return;
  }
  if (!gis.hasGrantedAllScopes(response, SCOPE)) {
    startAfterSignIn = false;
    showMessage('YouTube upload permission was not granted. Sign in again and allow "Manage your YouTube videos".');
    return;
  }
  accessToken = response.access_token;
  tokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
  showMessage('Signed in to Google.');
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
    accessToken = null;
    showMessage('Google sign-in expired. Click "Sign in again" — uploads will continue from where they stopped.');
  },
});

function addFiles(fileList) {
  const files = Array.from(fileList);
  const videos = files.filter(isVideoFile);
  const { added, duplicates } = queue.add(videos, {
    description: settings.defaultDescription,
    privacyStatus: settings.privacyStatus,
  });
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
    else if (key.startsWith('aria-')) node.setAttribute(key, value);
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

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea', { value: text });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function copyButton(label, getText) {
  const button = el('button', { type: 'button', class: 'secondary small', text: label });
  button.addEventListener('click', async () => {
    const ok = await copyText(getText());
    button.textContent = ok ? 'Copied ✓' : 'Copy failed';
    setTimeout(() => { button.textContent = label; }, 1500);
  });
  return button;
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
      onchange: (e) => {
        item.title = sanitizeTitle(e.target.value) || titleFromFilename(item.filename);
        e.target.value = item.title;
      },
    }));
  } else {
    titleCell.append(el('strong', { text: item.title }));
  }
  titleCell.append(el('span', { class: 'filename', text: item.filename }));

  // Status / progress
  const statusCell = el('td', { class: 'status' });
  const statusClass = item.status === 'done' ? 'status-done' : item.status === 'failed' ? 'status-failed' : '';
  statusCell.append(el('span', { class: statusClass, text: statusText(item) }));
  if (item.status !== 'failed') statusCell.append(el('progress', { max: 100, value: percent(item) }));
  if (item.note) statusCell.append(el('span', { class: 'note', text: item.note }));
  if (item.privacyWarning) statusCell.append(el('span', { class: 'warning note', text: item.privacyWarning }));

  // Link
  const linkCell = el('td');
  if (item.videoId) {
    const url = youtubeUrl(item.videoId);
    linkCell.append(el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: url }));
  }

  // Actions
  const actions = el('div', { class: 'actions' });
  if (item.status === 'done') {
    const msg = patientMessages(item.videoId, settings);
    actions.append(
      el('a', { class: 'button small', href: msg.mailto, text: 'Draft Email', onclick: () => { openingMailto = true; setTimeout(() => { openingMailto = false; }, 1000); } }),
      copyButton('Copy Text', () => msg.sms),
      copyButton('Copy Link', () => msg.link),
      el('label', { class: 'toggle' }, [
        el('input', { type: 'checkbox', checked: item.sent, onchange: (e) => { item.sent = e.target.checked; render(); } }),
        document.createTextNode('Sent ✓'),
      ]),
    );
  }
  if (item.status === 'failed') {
    actions.append(el('button', { type: 'button', class: 'small', text: 'Retry', onclick: () => queue.retry(item.id) }));
  }
  if (item.status !== 'done' && queue.canRemove(item)) {
    actions.append(el('button', { type: 'button', class: 'secondary small', text: 'Remove', onclick: () => queue.remove(item.id) }));
  }

  tr.append(titleCell, statusCell, linkCell, el('td', {}, [actions]));
  return tr;
}

function rowSignature(item) {
  return [item.status, percent(item), item.note, item.privacyWarning, item.error, item.videoId, item.sent, item.sessionUrl ? 1 : 0].join('|');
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
    if (!row || row.sig !== sig) {
      const tr = buildRow(item);
      if (row) row.tr.replaceWith(tr);
      row = { tr, sig };
      rows.set(item.id, row);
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
  $('demo-toggle').disabled = queue.busy;

  $('demo-banner').hidden = !settings.demoMode;
  $('auth-banner').hidden = queue.state !== 'auth';
  $('survey-warning').hidden = Boolean(settings.surveyUrl);
  const signedIn = Boolean(getToken());
  $('auth-status').textContent = settings.demoMode ? 'Demo — no Google account used' : signedIn ? 'Signed in' : 'Not signed in';
  $('sign-in').hidden = settings.demoMode || signedIn;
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
function showMessage(text) {
  $('message').textContent = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { $('message').textContent = ''; }, 8000);
}

// ---- Settings form ----
const form = $('settings-form');

function fillForm(values) {
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (form.elements[key]) form.elements[key].value = values[key];
  }
}

function applySettings(next) {
  settings = sanitizeSettings(next);
  const saved = saveSettings(window.localStorage, settings);
  rows.forEach((row) => { row.sig = ''; }); // rebuild mailto/SMS with new templates
  render();
  return saved;
}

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
  if (!confirm('Restore default templates and settings? Your Client ID will be kept.')) return;
  applySettings({ ...DEFAULT_SETTINGS, clientId: settings.clientId, demoMode: settings.demoMode });
  fillForm(settings);
});

// ---- Controls ----
$('demo-toggle').addEventListener('change', (e) => {
  applySettings({ ...settings, demoMode: e.target.checked });
});
$('add-demo').addEventListener('click', () => addFiles(createDemoFiles()));
$('sign-in').addEventListener('click', requestSignIn);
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

let openingMailto = false; // some browsers fire beforeunload for mailto: links
window.addEventListener('beforeunload', (e) => {
  if (openingMailto) return;
  if (queue.loop || queue.items.some((i) => i.status === 'done' && !i.sent)) {
    e.preventDefault();
    e.returnValue = '';
  }
});

fillForm(settings);
$('demo-toggle').checked = settings.demoMode;
render();
