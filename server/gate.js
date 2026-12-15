// What the pre-launch gate (FORCE_WAITLIST in worker.js) lets through. A visitor who is sent to
// the waitlist must still be able to read the legal pages that explain what happens to their
// data: privacy, terms and cookies, security.txt under /.well-known/, and the files those pages
// load. Only GET and HEAD pass; the Arena itself (every other page and /api/*) stays behind the
// gate.

const LEGAL_PAGES = ['/privacy', '/terms', '/cookies'];
const PREFIXES = ['/.well-known/', '/assets/', '/og/'];
const FAVICON_FILES = /^\/(favicon[^/]*|apple-touch-icon[^/]*)$/;

/**
 * @param {string} method
 * @param {string} pathname
 * @returns {boolean}
 */
export function isGatePassthrough(method, pathname) {
  const verb = method.toUpperCase();
  if (verb !== 'GET' && verb !== 'HEAD') return false;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (LEGAL_PAGES.includes(path)) return true;
  if (pathname.includes('..')) return false;
  if (PREFIXES.some(prefix => pathname.startsWith(prefix))) return true;
  return FAVICON_FILES.test(pathname);
}

/**
 * Whether the gate is on. The FORCE_WAITLIST Worker variable ("true"/"1" or "false"/"0") wins when
 * it is set; without it the default is the FORCE_WAITLIST constant in worker.js, passed in here.
 * @param {{ FORCE_WAITLIST?: string | boolean } | undefined} env
 * @param {boolean} [defaultOn] the constant in worker.js
 */
export function gateEnabled(env, defaultOn = true) {
  const value = String(env?.FORCE_WAITLIST ?? defaultOn).trim().toLowerCase();
  return value !== 'false' && value !== '0';
}
