// Permanent redirects for legacy URLs, as data (docs/architecture.md, "Redirects").
// Each row is tested in web/tests/worker/redirects.test.ts and checked end to end.
//
//   from   the path to match
//   match  'exact'   only that path
//          'folder'  the path itself, with a trailing slash, and anything below it
//                    (/careers, /careers/, /careers/team)
//   to     where it goes; the query string is kept (the browser keeps the #hash)
//
// Supabase email targets (/auth-callback.html, /update-password.html) are never redirected: they
// render in place (SPA_FALLBACK_ROUTES in server/routing.js). Only their clean forms move there.

/** @typedef {{ from: string, match: 'exact' | 'folder', to: string, reason: string }} RedirectRule */

/** @type {readonly RedirectRule[]} */
export const LEGACY_REDIRECTS = [
  { from: '/index.html', match: 'exact', to: '/', reason: 'One URL for the home page' },
  // Cycle 4 renamed the share cards so a corrected image reaches unfurlers; links already cached
  // by X, LinkedIn or Slack keep working.
  { from: '/og/landing.png', match: 'exact', to: '/og/landing-v2.png', reason: 'Share card renamed (cycle 4)' },
  {
    from: '/og/leaderboard.png',
    match: 'exact',
    to: '/og/leaderboard-v2.png',
    reason: 'Share card renamed (cycle 4)',
  },
  {
    from: '/about/about',
    match: 'folder',
    to: '/about/',
    reason: 'Duplicate copy of the about page',
  },
  {
    from: '/how-it-works/how-it-works',
    match: 'folder',
    to: '/how-it-works/',
    reason: 'Duplicate copy of the how-it-works page',
  },
  {
    from: '/careers',
    match: 'folder',
    to: '/about/',
    reason: 'The copied careers page was removed (PR #20)',
  },
  {
    from: '/auth-verify.html',
    match: 'exact',
    to: '/',
    reason: 'Developer diagnostics page, not for visitors',
  },
  // The clean URL used to be served by the clean-URL fallback while the file shipped.
  { from: '/auth-verify', match: 'exact', to: '/', reason: 'Developer diagnostics page, removed' },
  { from: '/verify.html', match: 'exact', to: '/', reason: 'Developer diagnostics page' },
  // Slice S6: sign-in pages on clean canonical paths. The query is kept, so ?redirect= survives.
  { from: '/login-modern.html', match: 'exact', to: '/login/', reason: 'Old sign-in page' },
  { from: '/login-modern', match: 'exact', to: '/login/', reason: 'Old sign-in page, clean URL' },
  { from: '/login/index.html', match: 'exact', to: '/login/', reason: 'One URL for sign-in' },
  {
    from: '/login/login',
    match: 'folder',
    to: '/login/',
    reason: 'Third copy of the sign-in page (and its redirect.html)',
  },
  { from: '/signup-modern.html', match: 'exact', to: '/signup/', reason: 'Old sign-up page' },
  { from: '/signup-modern', match: 'exact', to: '/signup/', reason: 'Old sign-up page, clean URL' },
  {
    from: '/forgot-password.html',
    match: 'exact',
    to: '/forgot-password/',
    reason: 'Old password reset request page',
  },
  {
    from: '/auth-callback',
    match: 'exact',
    to: '/auth-callback.html',
    reason: 'Clean URL of the email callback; the page itself stays at .html',
  },
  {
    from: '/update-password',
    match: 'exact',
    to: '/update-password.html',
    reason: 'Clean URL of the reset page; the page itself stays at .html',
  },
];

/**
 * @param {string} pathname
 * @param {readonly RedirectRule[]} [rules]
 * @returns {RedirectRule | undefined}
 */
export function findRedirect(pathname, rules = LEGACY_REDIRECTS) {
  return rules.find(rule =>
    rule.match === 'exact'
      ? pathname === rule.from
      : pathname === rule.from || pathname.startsWith(`${rule.from}/`),
  );
}

/**
 * A 301 to the rule's target on the same origin, keeping the query string, or null.
 * @param {URL} url
 * @param {readonly RedirectRule[]} [rules]
 * @returns {Response | null}
 */
export function redirectResponse(url, rules = LEGACY_REDIRECTS) {
  const rule = findRedirect(url.pathname, rules);
  if (!rule) {
    return null;
  }
  const target = new URL(rule.to, url);
  target.search = url.search;
  return new Response(null, { status: 301, headers: { Location: target.toString() } });
}

/**
 * The prerendered pages of the web app (web/react-router.config.ts). Workers static assets answer
 * `/leaderboard` with a temporary 307 to `/leaderboard/`; a permanent 301 tells search engines
 * which URL is the real one. A test fails when a prerendered page is missing from this list.
 * Only exact paths: client-only routes (/share, /settings, /compare) never redirect.
 * @type {ReadonlySet<string>}
 */
export const TRAILING_SLASH_PAGES = new Set([
  '/design',
  '/data',
  '/leaderboard',
  '/models',
  '/methodology',
  '/about',
  '/credits',
  '/how-it-works',
  '/faq',
  '/pricing',
  '/privacy',
  '/terms',
  '/cookies',
  '/developers',
  '/login',
  '/signup',
  '/forgot-password',
]);

/**
 * A 301 from a page's address without the trailing slash to the one with it (query kept), for
 * GET and HEAD only, or null.
 * @param {URL} url
 * @param {string} [method]
 * @returns {Response | null}
 */
export function trailingSlashRedirect(url, method = 'GET') {
  const verb = method.toUpperCase();
  if ((verb !== 'GET' && verb !== 'HEAD') || !TRAILING_SLASH_PAGES.has(url.pathname)) {
    return null;
  }
  const target = new URL(`${url.pathname}/`, url);
  target.search = url.search;
  return new Response(null, { status: 301, headers: { Location: target.toString() } });
}
