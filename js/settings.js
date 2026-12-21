// Non-PHI settings persisted in localStorage. OAuth tokens are never stored.
import { DEFAULT_EMAIL_BODY, DEFAULT_EMAIL_SUBJECT, DEFAULT_SMS_TEMPLATE } from './templates.js';

export const STORAGE_KEY = 'fre-uploader-settings-v1';
export const PRIVACY_OPTIONS = ['unlisted', 'private']; // never public

export const DEFAULT_SETTINGS = Object.freeze({
  clientId: '',
  surveyUrl: '',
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
