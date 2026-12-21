// Message templates and link helpers. Templates only ever contain the video
// link and survey link — never patient names, emails or phone numbers.

export const DEFAULT_EMAIL_SUBJECT = 'Your cataract surgery video';

export const DEFAULT_EMAIL_BODY = [
  'Hello,',
  '',
  'Thank you for trusting us with your cataract surgery. Here is the link to your surgery video (only people with this link can view it):',
  '{{VIDEO_URL}}',
  '',
  'We would be grateful if you could take a moment to complete a short survey about your experience:',
  '{{SURVEY_URL}}',
  '',
  'Thank you,',
  'Your surgical team',
].join('\n');

export const DEFAULT_SMS_TEMPLATE =
  'Your cataract surgery video: {{VIDEO_URL}} - Please take our short survey: {{SURVEY_URL}}';

/** Replace {{KEY}} placeholders. Unknown placeholders are left untouched. */
export function renderTemplate(template, vars) {
  return String(template ?? '').replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key] ?? '') : match,
  );
}

export function youtubeUrl(videoId) {
  return `https://youtu.be/${encodeURIComponent(videoId)}`;
}

/** mailto: with no recipient. Newlines become CRLF as RFC 6068 recommends. */
export function mailtoHref(subject, body) {
  const enc = (s) => encodeURIComponent(String(s ?? '').replace(/\r?\n/g, '\r\n'));
  return `mailto:?subject=${enc(subject)}&body=${enc(body)}`;
}

/** Build the per-video email/SMS content from settings. */
export function patientMessages(videoId, settings) {
  const vars = { VIDEO_URL: youtubeUrl(videoId), SURVEY_URL: settings.surveyUrl || '' };
  const subject = renderTemplate(settings.emailSubject, vars);
  const body = renderTemplate(settings.emailBody, vars);
  return {
    link: vars.VIDEO_URL,
    mailto: mailtoHref(subject, body),
    sms: renderTemplate(settings.smsTemplate, vars),
  };
}
