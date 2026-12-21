// Static audit of the shipped app files (index.html, css/, js/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['.git', 'node_modules', 'tests']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(path, out);
    } else {
      out.push(path);
    }
  }
  return out;
}

const files = walk(ROOT);
const jsFiles = files.filter((f) => f.endsWith('.js'));
const webFiles = files.filter((f) => /\.(html|js|css)$/.test(f));
const read = (f) => readFileSync(f, 'utf8');
const rel = (f) => relative(ROOT, f);

const ALLOWED_URL_PREFIXES = [
  'https://accounts.google.com/gsi/', // Google Identity Services (script, CSP)
  'https://www.googleapis.com/upload/youtube/v3/', // resumable upload endpoint
  'https://www.googleapis.com/auth/youtube.upload', // OAuth scope
  'https://youtu.be/', // links to uploaded videos
  'https://example.com/', // placeholder survey URL
  'http://www.w3.org/2000/svg',
];
const ALLOWED_EXACT = new Set(['https://www.googleapis.com']); // CSP connect-src origin

test('found the app files to audit', () => {
  assert.ok(jsFiles.length >= 7, `js files: ${jsFiles.map(rel)}`);
  assert.ok(webFiles.some((f) => f.endsWith('index.html')));
  assert.ok(webFiles.some((f) => f.endsWith('.css')));
});

test('no innerHTML / outerHTML / insertAdjacentHTML / document.write in any JS', () => {
  for (const f of jsFiles) {
    assert.doesNotMatch(read(f), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, rel(f));
  }
});

test('no eval / new Function / string timers in any JS', () => {
  for (const f of jsFiles) {
    assert.doesNotMatch(read(f), /\beval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*['"`]/, rel(f));
  }
});

test('no console logging (tokens / file data can never leak to the console)', () => {
  for (const f of jsFiles) assert.doesNotMatch(read(f), /\bconsole\./, rel(f));
});

test('no external URLs other than Google Identity Services and Google/YouTube APIs', () => {
  for (const f of webFiles) {
    const urls = read(f).match(/https?:\/\/[^\s"'`)<>;,]+/g) || [];
    for (const url of urls) {
      const ok = ALLOWED_EXACT.has(url) || ALLOWED_URL_PREFIXES.some((p) => url.startsWith(p));
      assert.ok(ok, `${rel(f)}: disallowed URL ${url}`);
    }
  }
});

test('only one external script: Google Identity Services', () => {
  const html = read(join(ROOT, 'index.html'));
  const srcs = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(srcs.filter((s) => /^https?:/.test(s)), ['https://accounts.google.com/gsi/client']);
  assert.doesNotMatch(html, /<link[^>]+href="https?:/, 'no external stylesheets/fonts');
  assert.doesNotMatch(read(join(ROOT, 'css', 'style.css')), /@import|url\(\s*['"]?https?:/);
});

test('no email addresses, OAuth client IDs or obvious secrets committed', () => {
  for (const f of webFiles) {
    const text = read(f);
    assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, `${rel(f)}: email address`);
    // the only allowed client-ID-looking string is the obvious placeholder in the settings field
    const ids = text.match(/\d+-[a-z0-9]+\.apps\.googleusercontent\.com/g) || [];
    assert.ok(ids.every((id) => id === '1234567890-abc.apps.googleusercontent.com'), `${rel(f)}: client id ${ids}`);
    assert.doesNotMatch(text, /AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z_-]+|GOCSPX-/, `${rel(f)}: secret`);
  }
});

test('privacy select offers only unlisted (default) and private — never public', () => {
  const html = read(join(ROOT, 'index.html'));
  const options = [...html.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(options, ['unlisted', 'private']);
  for (const f of jsFiles) assert.doesNotMatch(read(f), /['"]public['"]/, rel(f));
});

test('demo mode banner text is present', () => {
  assert.match(read(join(ROOT, 'index.html')), /DEMO MODE — no real YouTube upload/);
});
