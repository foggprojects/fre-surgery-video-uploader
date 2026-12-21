// CSV export (RFC 4180) with spreadsheet formula-injection protection.
import { youtubeUrl } from './templates.js';

export const CSV_COLUMNS = ['video_title', 'filename', 'youtube_url', 'status', 'uploaded_at'];

/** Prefix cells that a spreadsheet would treat as a formula with a quote. */
export function neutralizeFormula(value) {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function csvCell(value) {
  const s = neutralizeFormula(value == null ? '' : String(value));
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows) {
  const lines = [CSV_COLUMNS, ...rows.map((r) => CSV_COLUMNS.map((c) => r[c]))];
  return lines.map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function itemsToCsvRows(items) {
  return items.map((item) => ({
    video_title: item.title,
    filename: item.filename,
    youtube_url: item.videoId ? youtubeUrl(item.videoId) : '',
    status: item.status === 'done' && item.demo ? 'done (demo)' : item.status,
    uploaded_at: item.uploadedAt || '',
  }));
}
