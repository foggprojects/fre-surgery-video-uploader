// Same-tab Google OAuth 2.0 redirect helpers (no popups, no third-party script).
// The access token comes back in the URL fragment; the page clears it immediately and checks the CSRF state.

export const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const OAUTH_STATE_KEY = 'fre-uploader-oauth-state-v1';
export const STATE_MAX_AGE_MS = 15 * 60 * 1000;

/** Exact page URL without query string or hash, e.g. https://foggprojects.github.io/fre-surgery-video-uploader/ */
export function redirectUri(loc = window.location) {
  return loc.origin + loc.pathname;
}

/** Cryptographically random CSRF nonce (hex). */
export function randomNonce(cryptoObj = globalThis.crypto) {
  const bytes = new Uint8Array(24);
  cryptoObj.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Build the Google authorization URL for the implicit (token) flow.
 * loginHint is only added when given; prompt only when given.
 */
export function buildAuthUrl({ clientId, redirect, scope, state, prompt, loginHint }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'token',
    scope,
    include_granted_scopes: 'false',
    state,
  });
  if (prompt) params.set('prompt', prompt);
  if (loginHint) params.set('login_hint', loginHint);
  return AUTH_ENDPOINT + '?' + params.toString();
}

/** True when the URL fragment looks like a Google OAuth response. */
export function isOAuthResponseHash(hash) {
  if (!hash) return false;
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  return p.has('access_token') || p.has('error');
}

/** Parse the URL fragment into the fields we use. */
export function parseOAuthHash(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  return {
    accessToken: p.get('access_token') || '',
    expiresIn: Number(p.get('expires_in')) || 0,
    scope: p.get('scope') || '',
    state: p.get('state') || '',
    error: p.get('error') || '',
  };
}

/** True if the returned scope list (space-separated) includes the required scope. */
export function hasScope(scopeString, required) {
  return String(scopeString || '').split(/\s+/).filter(Boolean).includes(required);
}

/**
 * Validate the returned state against the saved pending request.
 * Returns the kind ('youtube' | 'gmail') when valid, otherwise null.
 */
export function verifyState(saved, returnedState, now = Date.now()) {
  if (!saved || typeof saved !== 'object') return null;
  if (saved.kind !== 'youtube' && saved.kind !== 'gmail') return null;
  if (typeof saved.nonce !== 'string' || !saved.nonce) return null;
  if (typeof returnedState !== 'string' || returnedState !== saved.nonce) return null;
  const ts = Number(saved.ts);
  if (!Number.isFinite(ts)) return null;
  const age = now - ts;
  if (age > STATE_MAX_AGE_MS || age < -60_000) return null;
  return saved.kind;
}
