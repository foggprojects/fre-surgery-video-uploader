// Message templates and link helpers. Templates only ever contain the video
// link and survey link — never patient names, emails or phone numbers.

export const DEFAULT_EMAIL_SUBJECT = 'Your Cataract Surgery Video';

export const DEFAULT_EMAIL_BODY = [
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
