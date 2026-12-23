// Gmail helpers: email template (subject + body, no patient details) and Gmail API sending.
// The template (subject + body, no patient details) is saved in localStorage.
// Patient email addresses typed per row live only in memory on the queue item
// and are never written to storage, cookies, the URL bar or any server.

export const GMAIL_TEMPLATE_KEY = 'fre-uploader-gmail-template-v1';

export const DEFAULT_GMAIL_TEMPLATE = Object.freeze({
  subject: 'Your Cataract Surgery Video',
  body: [
    'Dear Friend,',
    '',
    "I hope you're doing well and enjoying the benefits of your cataract surgery. First and foremost, I want to thank you for trusting me with your care. It was truly a pleasure to work with you throughout the process, and I'm glad to see you're on the path to better vision.",
    '',
    'If you are happy with the outcome of your surgery and your experience in our office, I would greatly appreciate it if you could take a moment to leave a 5-star review on our Google page. Your kind feedback helps others find the quality care they deserve.',
    '',
    'You can submit your review here: https://search.google.com/local/writereview?placeid=ChIJN8sulDVdlIARr2VjXbVKRB4',
    '',
    "Also, if you'd like to revisit the details of your surgery, you can view a video about the procedure here: {{LINK}}",
    '',
    "Thank you again for your trust and support. If you need anything, please don't hesitate to reach out.",
    '',
    'Best regards,',
    '',
    'Dr. Steven Fogg',
    '',
    '(559) 269-7000',
  ].join('\n'),
});

/** Keep only string subject/body; fall back to the defaults when missing. */
export function sanitizeGmailTemplate(input) {
  const out = { ...DEFAULT_GMAIL_TEMPLATE };
  if (input && typeof input === 'object') {
    if (typeof input.subject === 'string') out.subject = input.subject;
    if (typeof input.body === 'string') out.body = input.body;
  }
  return out;
}

export function loadGmailTemplate(storage) {
  try {
    const raw = storage && storage.getItem(GMAIL_TEMPLATE_KEY);
    const template = sanitizeGmailTemplate(raw ? JSON.parse(raw) : null);
    // One-time fix: an older saved template with the old review short link gets the direct link.
    const OLD_REVIEW_URL = 'https://g.co/kgs/XTFPAHM';
    const NEW_REVIEW_URL = 'https://search.google.com/local/writereview?placeid=ChIJN8sulDVdlIARr2VjXbVKRB4';
    if (template.body.includes(OLD_REVIEW_URL)) {
      template.body = template.body.split(OLD_REVIEW_URL).join(NEW_REVIEW_URL);
      saveGmailTemplate(storage, template);
    }
    return template;
  } catch {
    return sanitizeGmailTemplate(null);
  }
}

/** Saves subject and body only. Returns true if saved. */
export function saveGmailTemplate(storage, template) {
  try {
    storage.setItem(GMAIL_TEMPLATE_KEY, JSON.stringify(sanitizeGmailTemplate(template)));
    return true;
  } catch {
    return false;
  }
}

/** Put the YouTube link where {{LINK}} appears ({{VIDEO_URL}} also works). */
export function fillLink(text, link) {
  return String(text ?? '').replace(/\{\{\s*(LINK|VIDEO_URL)\s*\}\}/g, () => String(link ?? ''));
}

export function gmailMessage(template, link) {
  const t = sanitizeGmailTemplate(template);
  return { subject: fillLink(t.subject, link), body: fillLink(t.body, link) };
}

/** Gmail "compose" URL. Opens a pre-filled draft; nothing is sent automatically. */
export function gmailComposeUrl(email, subject, body) {
  const enc = (s) => encodeURIComponent(String(s ?? ''));
  return `https://mail.google.com/mail/?view=cm&fs=1&to=${enc(String(email ?? '').trim())}&su=${enc(subject)}&body=${enc(body)}`;
}

// ---- Sending with the Gmail API (gmail.send: send-only, cannot read the inbox) ----

export const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

/** Practical check for one plain email address (no names, lists, whitespace or header-breaking characters). */
export function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  if (/[\r\n]/.test(email)) return false;
  const s = email.trim();
  if (!s || s.length > 254 || /\s/.test(s)) return false;
  if (/[<>(),;:"[\]\\]/.test(s)) return false;
  const m = /^([^@]+)@([^@]+)$/.exec(s);
  if (!m) return false;
  const [, local, domain] = m;
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (!/^[A-Za-z0-9_.!#$%&'*+/=?^`{|}~-]+$/.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((l) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l))) return false;
  return /^[A-Za-z]{2,}$/.test(labels[labels.length - 1]) || /^xn--[A-Za-z0-9-]+$/i.test(labels[labels.length - 1]);
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('encodeBase64Url expects bytes');
}

function base64Std(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return btoa(binary);
}

/** Base64url without padding (what the Gmail API expects in "raw"). */
export function encodeBase64Url(bytes) {
  return base64Std(toBytes(bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const utf8 = (s) => new TextEncoder().encode(s);

/** RFC 2047 "B" encoded-words, split so each word stays within 75 characters. */
function encodeHeaderWord(text) {
  const words = [];
  let chunk = [];
  let chunkBytes = 0;
  for (const ch of text) {
    const n = utf8(ch).length;
    if (chunkBytes + n > 36 && chunk.length) {
      words.push(`=?UTF-8?B?${base64Std(utf8(chunk.join('')))}?=`);
      chunk = [];
      chunkBytes = 0;
    }
    chunk.push(ch);
    chunkBytes += n;
  }
  if (chunk.length) words.push(`=?UTF-8?B?${base64Std(utf8(chunk.join('')))}?=`);
  return words.join('\r\n ');
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Convert plain-text paragraphs into Gmail-style flowing HTML with clickable https links. */
function bodyToHtml(text) {
  const lines = String(text ?? '').replace(/\r\n|\r/g, '\n').split('\n');
  const rendered = lines.map((line) => {
    if (!line.trim()) return '<div><br></div>';
    const linked = escapeHtml(line).replace(
      /(https?:\/\/[^\s<>"']+)/g,
      (url) => `<a href="${url}">${url}</a>`,
    );
    return `<div>${linked}</div>`;
  });
  return `<div dir="ltr">${rendered.join('')}</div>`;
}

function wrapBase64(b64) {
  return b64.replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}

/**
 * Build a multipart/alternative (text/plain + text/html) UTF-8 RFC 2822 email
 * and return it base64url-encoded for Gmail API { raw }.
 * Throws if "to" or "subject" contains CR/LF (header injection) or "to" is not a valid address.
 */
export function buildRawEmail({ to, subject, body }) {
  const toStr = String(to ?? '').trim();
  const subjectStr = String(subject ?? '');
  if (/[\r\n]/.test(String(to ?? '')) || /[\r\n]/.test(subjectStr)) {
    throw new Error('Email address or subject contains a line break.');
  }
  if (!isValidEmail(toStr)) throw new Error('Invalid email address.');
  // eslint-disable-next-line no-control-regex
  const subjectHeader = /[^\x20-\x7E]/.test(subjectStr) ? encodeHeaderWord(subjectStr) : subjectStr;
  const plainBody = String(body ?? '').replace(/\r\n|\r|\n/g, '\r\n');
  const htmlBody = bodyToHtml(body);
  const boundary = 'fre-surgery-video-alt-boundary';
  const message = [
    `To: ${toStr}`,
    `Subject: ${subjectHeader}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(base64Std(utf8(plainBody))),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(base64Std(utf8(htmlBody))),
    '',
    `--${boundary}--`,
  ].join('\r\n');
  return encodeBase64Url(utf8(message));
}

/** Friendly reason from a Gmail API error response. */
function gmailErrorText(status, data) {
  const apiMessage = data && data.error && typeof data.error.message === 'string' ? data.error.message : '';
  if (status === 401) return 'Google sign-in expired.';
  if (status === 403) return apiMessage ? `Not allowed: ${apiMessage}` : 'Not allowed (sign-in expired or permission missing).';
  if (status === 429) return 'Gmail is busy (too many requests). Try again in a minute.';
  if (apiMessage) return apiMessage;
  return `Gmail error ${status}`;
}

/** Send one email as the signed-in Google account. Returns { ok, status, id, error }. */
export async function sendGmailMessage({ fetch: fetchFn, token, to, subject, body }) {
  let raw;
  try {
    raw = buildRawEmail({ to, subject, body });
  } catch (err) {
    return { ok: false, status: 0, id: null, error: err && err.message ? err.message : 'Invalid email.' };
  }
  let response;
  try {
    response = await fetchFn(GMAIL_SEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
    });
  } catch {
    return { ok: false, status: 0, id: null, error: 'Network error while sending.' };
  }
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (response.ok) return { ok: true, status: response.status, id: data && data.id ? data.id : null, error: null };
  return { ok: false, status: response.status, id: null, error: gmailErrorText(response.status, data) };
}
