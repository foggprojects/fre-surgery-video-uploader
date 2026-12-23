// Non-PHI settings persisted in localStorage. OAuth tokens are never stored.
import { DEFAULT_EMAIL_BODY, DEFAULT_EMAIL_SUBJECT, DEFAULT_SMS_TEMPLATE } from './templates.js';

export const STORAGE_KEY = 'fre-uploader-settings-v2';
export const PRIVACY_OPTIONS = ['unlisted', 'private']; // global default: never public

// Per-video visibility. Every new video starts Unlisted; Public is only ever
// chosen on purpose, one video at a time (e.g. when the patient signed a release).
export const VIDEO_VISIBILITY_OPTIONS = ['public', 'unlisted'];
export const DEFAULT_VIDEO_VISIBILITY = 'public';

export const DEFAULT_SETTINGS = Object.freeze({
  clientId: '365207179343-cbp9ki7r6sv38cubqje7hnlcaukkouss.apps.googleusercontent.com',
  surveyUrl: 'https://search.google.com/local/writereview?placeid=ChIJN8sulDVdlIARr2VjXbVKRB4',
  emailSubject: DEFAULT_EMAIL_SUBJECT,
  emailBody: DEFAULT_EMAIL_BODY,
  smsTemplate: DEFAULT_SMS_TEMPLATE,
  defaultDescription: '',
  privacyStatus: 'unlisted',
  demoMode: false,
});

export function sanitizePrivacy(value) {
  return PRIVACY_OPTIONS.includes(value) ? value : 'unlisted';
}

/** Per-video visibility: only "public" chosen explicitly becomes public. */
export function sanitizeVideoVisibility(value) {
  return VIDEO_VISIBILITY_OPTIONS.includes(value) ? value : DEFAULT_VIDEO_VISIBILITY;
}

/** Keep only known keys with the right types. */
export function sanitizeSettings(input) {
  const out = { ...DEFAULT_SETTINGS };
  if (input && typeof input === 'object') {
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      const def = DEFAULT_SETTINGS[key];
      if (typeof input[key] === typeof def) out[key] = input[key];
    }
  }
  out.clientId = out.clientId.trim();
  out.surveyUrl = out.surveyUrl.trim();
  out.privacyStatus = sanitizePrivacy(out.privacyStatus);
  return out;
}

// Old Google review short link, which only opened a Google search for Dr. Fogg.
export const OLD_REVIEW_URL = 'https://g.co/kgs/XTFPAHM';

/** Replace the old review short link with the direct write-a-review link; other text is untouched. */
function migrateReviewLink(value) {
  return typeof value === 'string' && value.includes(OLD_REVIEW_URL)
    ? value.split(OLD_REVIEW_URL).join(DEFAULT_SETTINGS.surveyUrl)
    : value;
}

export function loadSettings(storage) {
  try {
    const raw = storage && storage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const settings = sanitizeSettings(parsed);
    if (parsed && typeof parsed === 'object') {
      // One-time fix: saved templates that still contain the old review link get the direct link.
      const emailBody = migrateReviewLink(settings.emailBody);
      const surveyUrl = migrateReviewLink(settings.surveyUrl).trim();
      if (emailBody !== settings.emailBody || surveyUrl !== settings.surveyUrl) {
        settings.emailBody = emailBody;
        settings.surveyUrl = surveyUrl;
        saveSettings(storage, settings);
      }
    }
    return settings;
  } catch {
    return sanitizeSettings(null);
  }
}

/** Returns true if saved; false if storage is unavailable (e.g. locked-down browser). */
export function saveSettings(storage, settings) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitizeSettings(settings)));
    return true;
  } catch {
    return false;
  }
}
