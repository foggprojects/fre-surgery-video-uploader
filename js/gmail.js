// Gmail compose links for sending each patient their video link.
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
    'You can submit your review here: https://g.co/kgs/XTFPAHM',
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
    return sanitizeGmailTemplate(raw ? JSON.parse(raw) : null);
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
