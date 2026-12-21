// Filename helpers. The surgical video machine names files with a random
// number (e.g. "10428.mp4"); that number becomes the YouTube title.

export const MAX_TITLE_LENGTH = 100; // YouTube limit

/** Strip any directory part (both / and \ separators). */
export function baseName(name) {
  const parts = String(name ?? '').split(/[\\/]/);
  return parts[parts.length - 1];
}

/** Make a string safe for a YouTube title: no < or >, single-line, max 100 chars. */
export function sanitizeTitle(title) {
  return String(title ?? '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_LENGTH)
    .trim();
}

/** "D:\\DCIM\\10428.MP4" -> "10428"; "a.b.mp4" -> "a.b"; ".mp4" -> "Untitled". */
export function titleFromFilename(name) {
  const base = baseName(name).trim();
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : dot === 0 ? '' : base;
  return sanitizeTitle(stem) || 'Untitled';
}

/** Accept MP4s (by extension) and anything the browser reports as video/*. */
export function isVideoFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  return type.startsWith('video/') || /\.mp4$/i.test(String(file.name || ''));
}
