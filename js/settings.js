// Non-PHI settings persisted in localStorage. OAuth tokens are never stored.
import { DEFAULT_EMAIL_BODY, DEFAULT_EMAIL_SUBJECT, DEFAULT_SMS_TEMPLATE } from './templates.js';

export const STORAGE_KEY = 'fre-uploader-settings-v2';
export const PRIVACY_OPTIONS = ['unlisted', 'private']; // global default: never public

// Per-video visibility. Every new video starts Unlisted; Public is only ever
// chosen on purpose, one video at a time (e.g. when the patient signed a release).
export const VIDEO_VISIBILITY_OPTIONS = ['unlisted', 'public'];
export const DEFAULT_VIDEO_VISIBILITY = 'unlisted';

export const DEFAULT_SETTINGS = Object.freeze({
  clientId: '365207179343-cbp9ki7r6sv38cubqje7hnlcaukkouss.apps.googleusercontent.com',
  surveyUrl: 'https://g.co/kgs/XTFPAHM',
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

export function loadSettings(storage) {
  try {
    const raw = storage && storage.getItem(STORAGE_KEY);
    return sanitizeSettings(raw ? JSON.parse(raw) : null);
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
