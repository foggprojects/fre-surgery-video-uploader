import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EMAIL_BODY,
  DEFAULT_EMAIL_SUBJECT,
  DEFAULT_SMS_TEMPLATE,
  mailtoHref,
  patientMessages,
  renderTemplate,
  youtubeUrl,
} from '../js/templates.js';
import { DEFAULT_SETTINGS, loadSettings, sanitizeSettings, saveSettings, STORAGE_KEY } from '../js/settings.js';

const VARS = { VIDEO_URL: 'https://youtu.be/abc123XYZ_-', SURVEY_URL: 'https://example.com/surgery-survey' };

test('renderTemplate replaces every placeholder occurrence', () => {
  assert.equal(
    renderTemplate('Video {{VIDEO_URL}} / {{ SURVEY_URL }} / again {{VIDEO_URL}}', VARS),
    'Video https://youtu.be/abc123XYZ_- / https://example.com/surgery-survey / again https://youtu.be/abc123XYZ_-',
  );
});

test('renderTemplate leaves unknown placeholders and handles empty values', () => {
  assert.equal(renderTemplate('{{OTHER}} {{SURVEY_URL}}', { SURVEY_URL: '' }), '{{OTHER}} ');
  assert.equal(renderTemplate(undefined, VARS), '');
});

test('default templates contain both placeholders', () => {
  for (const t of [DEFAULT_EMAIL_BODY, DEFAULT_SMS_TEMPLATE]) {
    assert.match(t, /\{\{VIDEO_URL\}\}/);
    assert.match(t, /\{\{SURVEY_URL\}\}/);
  }
});

test('mailto has no recipient and is fully URL-encoded with CRLF newlines', () => {
  const href = mailtoHref('Your video & survey?', 'Line 1\nLink: https://youtu.be/x?a=1&b=2\n100% done #1');
  assert.ok(href.startsWith('mailto:?subject='), 'no recipient before "?"');
  const values = href.slice('mailto:?subject='.length).replace('&body=', '');
  assert.ok(!/[ \r\n&#?=]/.test(values), 'no raw special characters inside values');
  assert.equal(decodeURIComponent(href.match(/subject=([^&]*)/)[1]), 'Your video & survey?');
  assert.equal(decodeURIComponent(href.match(/body=(.*)$/)[1]), 'Line 1\r\nLink: https://youtu.be/x?a=1&b=2\r\n100% done #1');
  assert.ok(href.includes('%0D%0A'));
  assert.ok(href.includes('%26b%3D2'));
  assert.ok(!/[?&]to=/.test(href) && !href.includes('@'), 'no recipient anywhere');
});

test('patientMessages builds link, mailto and SMS from settings', () => {
  const settings = { ...DEFAULT_SETTINGS, surveyUrl: 'https://example.com/surgery-survey' };
  const msg = patientMessages('abc123XYZ_-', settings);
  assert.equal(msg.link, 'https://youtu.be/abc123XYZ_-');
  assert.equal(msg.sms, renderTemplate(DEFAULT_SMS_TEMPLATE, VARS));
  assert.ok(msg.mailto.startsWith(`mailto:?subject=${encodeURIComponent(DEFAULT_EMAIL_SUBJECT)}&body=`));
  assert.ok(decodeURIComponent(msg.mailto).includes('https://example.com/surgery-survey'));
  assert.ok(decodeURIComponent(msg.mailto).includes('https://youtu.be/abc123XYZ_-'));
  assert.equal(youtubeUrl('a b'), 'https://youtu.be/a%20b');
});

test('settings: privacy can never be public; unknown keys/types dropped', () => {
  assert.equal(DEFAULT_SETTINGS.privacyStatus, 'unlisted');
  assert.equal(sanitizeSettings({ privacyStatus: 'public' }).privacyStatus, 'unlisted');
  assert.equal(sanitizeSettings({ privacyStatus: 'private' }).privacyStatus, 'private');
  const s = sanitizeSettings({ surveyUrl: 42, extra: 'x', demoMode: true });
  assert.equal(s.surveyUrl, '');
  assert.equal(s.demoMode, true);
  assert.equal('extra' in s, false);
});

test('settings round-trip through storage and survive broken storage', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(saveSettings(storage, { ...DEFAULT_SETTINGS, surveyUrl: ' https://example.com/s ' }), true);
  assert.equal(loadSettings(storage).surveyUrl, 'https://example.com/s');
  assert.equal(Object.keys(JSON.parse(store.get(STORAGE_KEY))).sort().join(), Object.keys(DEFAULT_SETTINGS).sort().join());
  store.set(STORAGE_KEY, '{not json');
  assert.deepEqual(loadSettings(storage), sanitizeSettings(null));
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.deepEqual(loadSettings(broken), sanitizeSettings(null));
  assert.equal(saveSettings(broken, DEFAULT_SETTINGS), false);
});
