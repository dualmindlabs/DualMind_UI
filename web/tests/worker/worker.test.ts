import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { IMMUTABLE_CACHE, LEGACY_NO_STORE } from '../../../server/caching.js';
import {
  HASHED_ASSET_RE,
  isHashedAsset,
  isNoindexPath,
  isSpaFallbackRoute,
  serveSpaFallback,
  SPA_FALLBACK_ROUTES,
} from '../../../server/routing.js';
import { resetWebManifestCache } from '../../../server/web-manifest.js';
import worker from '../../../worker.js';
import { DIST, type FakeAssets, fakeAssets } from './fake-assets';

// The Arena Worker (../../../worker.js) in Node, with a fake static-assets binding and a fake
// backend: no network, no wrangler. tests/e2e covers the same Worker running in workerd.

const ORIGIN = 'https://arena.dualmindlab.tech';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// Production has the gate on (FORCE_WAITLIST = true in worker.js). The Worker variable overrides it
// both ways; GATE_ON pins the default state, GATE_OFF is the opened Arena.
const GATE_ON = { FORCE_WAITLIST: 'true' };
const GATE_OFF = { FORCE_WAITLIST: 'false' };

let assets: FakeAssets;
let backend: Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;

beforeEach(() => {
  resetWebManifestCache();
  assets = fakeAssets(DIST);
  backend = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(
      new Response('{"status":"ok"}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', backend);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The URL of the first request the fake backend received. */
function backendUrl(): string {
  const input = backend.mock.calls[0]?.[0];
  if (input instanceof Request) return input.url;
  if (input instanceof URL) return input.href;
  return input ?? '';
}

function call(
  pathAndQuery: string,
  {
    cookie,
    method = 'GET',
    env = GATE_ON,
  }: { cookie?: string; method?: string; env?: object } = {},
) {
  const headers = new Headers();
  if (cookie) headers.set('Cookie', cookie);
  const request = new Request(`${ORIGIN}${pathAndQuery}`, { method, headers });
  return worker.fetch(request, { ASSETS: assets, ...env });
}

const preview = (pathAndQuery: string, options: { method?: string; env?: object } = {}) =>
  call(pathAndQuery, { cookie: 'dm_preview=1', ...options });

describe('waitlist gate (FORCE_WAITLIST)', () => {
  it('sends visitors without the preview cookie to the waitlist, keeping the query', async () => {
    const response = await call('/leaderboard/?utm_source=x');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'https://early.dualmindlab.tech/?utm_source=x&ref=arena',
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(assets.requested).toEqual([]);
  });

  it('keeps an existing ref and gates every method, the API included', async () => {
    const response = await call('/design/?ref=newsletter');
    expect(response.headers.get('location')).toBe('https://early.dualmindlab.tech/?ref=newsletter');
    expect((await call('/api/arena/battle', { method: 'POST' })).status).toBe(302);
    expect(backend).not.toHaveBeenCalled();
  });

  it('?preview=dualmind-preview serves the Arena and sets the 30-day cookie', async () => {
    const response = await call('/?preview=dualmind-preview');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('blind battles between AI models');
    expect(response.headers.get('set-cookie')).toBe(
      'dm_preview=1; Max-Age=2592000; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('?preview=off clears the cookie and redirects', async () => {
    const response = await call('/?preview=off', { cookie: 'dm_preview=1' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://early.dualmindlab.tech/?ref=arena');
    expect(response.headers.get('set-cookie')).toBe(
      'dm_preview=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
  });

  it('the cookie bypasses the gate; other values do not', async () => {
    expect((await call('/', { cookie: 'theme=dark; dm_preview=1' })).status).toBe(200);
    expect((await call('/', { cookie: 'dm_preview=0' })).status).toBe(302);
    expect((await call('/', { cookie: 'xdm_preview=1' })).status).toBe(302);
  });
});

describe('waitlist gate: legal pages stay public', () => {
  it.each([
    '/privacy/',
    '/privacy',
    '/terms/',
    '/cookies/',
    '/.well-known/security.txt',
    '/assets/root-AbCd_123.js',
    '/favicon.ico',
    '/og/share.png',
  ])('%s is not redirected to the waitlist', async pathAndQuery => {
    const response = await call(pathAndQuery);
    expect(response.status).not.toBe(302);
  });

  it('serves a prerendered legal page without the preview cookie', async () => {
    assets = fakeAssets({
      ...DIST,
      '/privacy/index.html': '<!doctype html><title>Privacy · DualMind Arena</title>',
    });
    const response = await worker.fetch(new Request(`${ORIGIN}/privacy/`), { ASSETS: assets });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Privacy');
  });

  it.each(['/', '/leaderboard/', '/privacy/x', '/assets', '/.well-known', '/api/health'])(
    '%s is still gated',
    async pathAndQuery => {
      expect((await call(pathAndQuery)).status).toBe(302);
    },
  );

  it('only GET and HEAD pass', async () => {
    expect((await call('/privacy/', { method: 'POST' })).status).toBe(302);
  });

  it('the FORCE_WAITLIST variable "false" switches the gate off', async () => {
    const response = await call('/', { env: { FORCE_WAITLIST: 'false' } });
    expect(response.status).toBe(200);
  });
});

describe('the Arena when opened with FORCE_WAITLIST="false"', () => {
  it('serves every page without a cookie, the API included', async () => {
    for (const pathAndQuery of ['/', '/leaderboard/', '/design/', '/robots.txt', '/sitemap.xml']) {
      const response = await call(pathAndQuery, { env: GATE_OFF });
      expect(response.status, pathAndQuery).not.toBe(302);
    }
    const home = await call('/', { env: GATE_OFF });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('blind battles between AI models');
    expect((await call('/api/health', { env: GATE_OFF })).status).toBe(200);
  });

  it('does not set the preview cookie or redirect on ?preview links', async () => {
    const on = await call('/?preview=dualmind-preview', { env: GATE_OFF });
    expect(on.status).toBe(200);
    expect(on.headers.get('set-cookie')).toBeNull();
    expect((await call('/?preview=off', { env: GATE_OFF })).status).toBe(200);
  });

  it('is gated when no variable is set (the constant is true)', async () => {
    expect((await call('/', { env: {} })).status).toBe(302);
  });
});

describe('web app pages', () => {
  it('serves the prerendered /design/ page, kept out of search results', async () => {
    const response = await preview('/design/');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Design system · DualMind Arena');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    // Web pages revalidate (ETag) instead of the legacy no-store, and get the enforced CSP.
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self' 'sha256-");
    expect(response.headers.get('content-security-policy-report-only')).toBeNull();
  });

  it('serves the prerendered landing page at / with the enforced CSP', async () => {
    const response = await preview('/');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('blind battles between AI models');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self' 'sha256-");
    expect(response.headers.get('content-security-policy-report-only')).toBeNull();
    // Unlike /design/, the landing page is meant for search engines.
    expect(response.headers.get('x-robots-tag')).toBeNull();
  });

  it('keeps /index.html as a permanent redirect to the landing page', async () => {
    const response = await preview('/index.html?ref=x');
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(`${ORIGIN}/?ref=x`);
  });

  it('serves the prerendered info pages as web pages (indexable, enforced CSP)', async () => {
    const response = await preview('/about/');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('About DualMind Arena');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('x-robots-tag')).toBeNull();
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self' 'sha256-");
  });

  it('redirects /design to /design/ with a permanent 301', async () => {
    const response = await preview('/design');
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('https://arena.dualmindlab.tech/design/');
  });

  it('caches hashed build files for a year', async () => {
    for (const file of [
      '/assets/root-AbCd_123.js',
      '/assets/root-Zz9-xY12.css',
      '/assets/bricolage-grotesque-latin-opsz-normal-Q1w2E3r4.woff2',
    ]) {
      const response = await preview(file);
      expect(response.status, file).toBe(200);
      expect(response.headers.get('cache-control'), file).toBe(IMMUTABLE_CACHE);
    }
  });
});

describe('legacy pages and files', () => {
  it('legacy pages: 200, no-store, security headers', async () => {
    for (const page of ['/legacy-sample', '/leaderboard/', '/models/']) {
      const response = await preview(page);
      expect(response.status, page).toBe(200);
      expect(response.headers.get('cache-control'), page).toBe(LEGACY_NO_STORE);
      expect(response.headers.get('x-frame-options'), page).toBe('DENY');
      // X-XSS-Protection is deprecated and dropped; legacy pages get a report-only CSP.
      expect(response.headers.get('x-xss-protection'), page).toBeNull();
      expect(response.headers.get('content-security-policy'), page).toBeNull();
      expect(response.headers.get('content-security-policy-report-only'), page).toContain(
        'https://cdn.jsdelivr.net',
      );
      expect(response.headers.get('x-robots-tag'), page).toBeNull();
    }
  });

  it('serves a legacy page at its clean URL, query kept', async () => {
    // Workers static assets serve /legacy-sample.html at its clean URL; the browser keeps the hash.
    const redirect = await preview('/legacy-sample.html?code=abc');
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get('location')).toBe('/legacy-sample?code=abc');

    const response = await preview('/legacy-sample?code=abc');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Legacy sample');
    expect(response.headers.get('cache-control')).toBe(LEGACY_NO_STORE);
    expect(response.headers.get('content-security-policy')).toBeNull();
    expect(response.headers.get('content-security-policy-report-only')).toContain(
      'https://cdn.jsdelivr.net',
    );
  });

  it('legacy assets keep their headers', async () => {
    expect((await preview('/assets/logo.png')).headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    );
    expect((await preview('/js/apiInstance.js')).headers.get('cache-control')).toBe(
      LEGACY_NO_STORE,
    );
    expect((await preview('/css/tokens.css')).headers.get('cache-control')).toBe(LEGACY_NO_STORE);
  });

  it('proxies /api/health to the backend /health', async () => {
    const response = await preview('/api/health');
    expect(response.status).toBe(200);
    expect(backend).toHaveBeenCalledTimes(1);
    expect(backendUrl()).toBe('https://api.dualmindlab.tech/health');
    expect(response.headers.get('x-dualmind-proxy-path')).toBeNull();
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('proxies other /api/* paths with their query, to BACKEND_URL when set', async () => {
    await preview('/api/arena/models?limit=5', { env: { BACKEND_URL: 'https://backend.test' } });
    expect(backendUrl()).toBe('https://backend.test/api/arena/models?limit=5');
  });

  it('redirects the removed careers page to /about/', async () => {
    const response = await preview('/careers/?from=x');
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(`${ORIGIN}/about/?from=x`);
  });

  it('answers unknown paths with the 404 page and status 404', async () => {
    for (const unknown of [
      '/does-not-exist',
      '/does-not-exist/',
      '/about/nope?x=1',
      // Deeper than the one id a share link has: not a share page (B4, it used to answer 200).
      '/share/x/y/z',
      '/share/x/y/',
      '/leaderboard/nope/deeper',
    ]) {
      const response = await preview(unknown);
      expect(response.status, unknown).toBe(404);
      expect(response.headers.get('content-type'), unknown).toContain('text/html');
      expect(await response.text(), unknown).toContain('This page took a wrong turn.');
      expect(response.headers.get('x-robots-tag'), unknown).toBe('noindex');
      expect(response.headers.get('cache-control'), unknown).toBe('no-cache');
      // The 404 page is a web page: enforced CSP with the build's script hashes.
      expect(response.headers.get('content-security-policy'), unknown).toContain(
        "script-src 'self' 'sha256-",
      );
    }
  });

  it('answers with plain text when the 404 page is not in the assets', async () => {
    const files = { ...DIST };
    delete files['/404.html'];
    const response = await worker.fetch(
      new Request(`${ORIGIN}/does-not-exist`, { headers: { Cookie: 'dm_preview=1' } }),
      { ASSETS: fakeAssets(files) },
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not Found');
  });

  it('a conditional request for an unknown path still gets the full 404 page', async () => {
    const request = new Request(`${ORIGIN}/does-not-exist`, {
      headers: { Cookie: 'dm_preview=1', 'If-None-Match': '"/404.html"' },
    });
    const response = await worker.fetch(request, { ASSETS: assets });
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('wrong turn');
  });

  it('serves robots.txt and sitemap.xml from the built files, not from inline text', async () => {
    const robots = await preview('/robots.txt');
    expect(robots.status).toBe(200);
    expect(await robots.text()).toContain('Sitemap: https://arena.dualmindlab.tech/sitemap.xml');
    const sitemap = await preview('/sitemap.xml');
    expect(sitemap.status).toBe(200);
    expect(sitemap.headers.get('content-type')).toContain('xml');
    expect(await sitemap.text()).toContain('<loc>https://arena.dualmindlab.tech/about/</loc>');
    expect(assets.requested).toEqual(expect.arrayContaining(['/robots.txt', '/sitemap.xml']));
  });

  it('worker.js no longer generates a sitemap or robots.txt', () => {
    const source = readFileSync(path.join(repoRoot, 'worker.js'), 'utf8');
    expect(source).not.toContain('<urlset');
    expect(source).not.toContain('User-agent');
  });
});

describe('routing helpers (server/routing.js)', () => {
  it('recognises Vite hashed files only', () => {
    for (const hashed of [
      '/assets/root-AbCd_123.js',
      '/assets/entry.client-B9x-Qa7Z.js',
      '/assets/app-Zz9-xY12.css',
      '/assets/dm-mono-latin-500-normal-Q1w2E3r4.woff2',
    ]) {
      expect(isHashedAsset(hashed), hashed).toBe(true);
    }
    for (const plain of [
      '/assets/logo.png',
      '/assets/background.png',
      '/assets/battleimage%201.png',
      '/assets/sub/root-AbCd_123.js',
      '/js/root-AbCd_123.js',
      '/assets/root-AbCd_12.js',
    ]) {
      expect(isHashedAsset(plain), plain).toBe(false);
    }
  });

  it('build.js checks the same hash pattern', () => {
    const buildScript = readFileSync(path.join(repoRoot, 'build.js'), 'utf8');
    expect(buildScript).toContain(`/${HASHED_ASSET_RE.source}/`);
  });

  it('lists the email targets, the share and settings pages, and matches paths and prefixes', () => {
    expect(SPA_FALLBACK_ROUTES).toEqual([
      '/update-password.html',
      '/auth-callback.html',
      '/share',
      '/share/*',
      '/settings',
      '/settings/',
      '/compare',
      '/compare/*',
      '/private',
      '/private/',
    ]);
    expect(isSpaFallbackRoute('/compare/')).toBe(true);
    expect(isSpaFallbackRoute('/compare/AbCdEfGhIjKlMnOpQrSt12')).toBe(true);
    expect(isSpaFallbackRoute('/compare/x/y')).toBe(false);
    expect(isSpaFallbackRoute('/auth-callback.html')).toBe(true);
    expect(isSpaFallbackRoute('/update-password.html')).toBe(true);
    expect(isSpaFallbackRoute('/auth-callback')).toBe(false);
    expect(isSpaFallbackRoute('/auth-callback.html/x')).toBe(false);
    const routes = ['/settings/', '/share/*'];
    expect(isSpaFallbackRoute('/settings/', routes)).toBe(true);
    expect(isSpaFallbackRoute('/settings', routes)).toBe(false);
    expect(isSpaFallbackRoute('/share/abc123', routes)).toBe(true);
    expect(isSpaFallbackRoute('/shared', routes)).toBe(false);
    expect(isSpaFallbackRoute('/settings/')).toBe(true);
    expect(isSpaFallbackRoute('/settings')).toBe(true);
    expect(isSpaFallbackRoute('/settings/x')).toBe(false);
    expect(isSpaFallbackRoute('/share')).toBe(true);
    expect(isSpaFallbackRoute('/share/')).toBe(true);
    expect(isSpaFallbackRoute('/share/index.html')).toBe(true);
    expect(isSpaFallbackRoute('/shared')).toBe(false);
    // A prefix route stands for one more segment: deeper addresses are not pages (they get a 404).
    expect(isSpaFallbackRoute('/share/x/')).toBe(true);
    expect(isSpaFallbackRoute('/share/x/y')).toBe(false);
    expect(isSpaFallbackRoute('/share/x/y/z')).toBe(false);
    expect(isSpaFallbackRoute('/share/index.html/x')).toBe(false);
  });

  it('serves the SPA fallback page with status 200 and no-cache', async () => {
    const response = await serveSpaFallback(new Request(`${ORIGIN}/share/abc?x=1`), {
      ASSETS: assets,
    });
    expect(response?.status).toBe(200);
    expect(response?.headers.get('cache-control')).toBe('no-cache');
    expect(response?.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await response?.text()).toContain('Loading');
    expect(assets.requested).toContain('/__spa-fallback');
    expect(response?.headers.get('X-Robots-Tag')).toBeNull();
  });

  it('keeps the settings page out of search results', async () => {
    const response = await serveSpaFallback(new Request(`${ORIGIN}/settings/`), {
      ASSETS: assets,
    });
    expect(response?.status).toBe(200);
    expect(response?.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(isNoindexPath('/settings/')).toBe(true);
    expect(isNoindexPath('/settings')).toBe(true);
    expect(isNoindexPath('/private/')).toBe(true);
    expect(isNoindexPath('/private')).toBe(true);
  });

  it('returns null when the fallback page is missing', async () => {
    const empty = fakeAssets({});
    expect(await serveSpaFallback(new Request(`${ORIGIN}/x`), { ASSETS: empty })).toBeNull();
    expect(await serveSpaFallback(new Request(`${ORIGIN}/x`), {})).toBeNull();
  });

  it('marks the style guide and the fallback page noindex', () => {
    expect(isNoindexPath('/design/')).toBe(true);
    expect(isNoindexPath('/design')).toBe(true);
    expect(isNoindexPath('/__spa-fallback')).toBe(true);
    expect(isNoindexPath('/designer/')).toBe(false);
    expect(isNoindexPath('/')).toBe(false);
  });
});

describe('methods other than GET and HEAD on page and file paths', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    '%s gets a 405 with Allow, with no file served',
    async method => {
      for (const path of ['/nonexistent', '/settings', '/compare/abc', '/about/', '/og/x.png']) {
        assets.requested.length = 0;
        const response = await preview(path, { method });
        expect(response.status, `${method} ${path}`).toBe(405);
        expect(response.headers.get('allow'), `${method} ${path}`).toBe('GET, HEAD');
        expect(assets.requested, `${method} ${path}`).toEqual([]);
        // The error answer leaves with the security headers like every other response.
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      }
    },
  );

  it('still serves GET and HEAD on an unknown path with the 404 page', async () => {
    expect((await preview('/nonexistent')).status).toBe(404);
    expect((await preview('/nonexistent', { method: 'HEAD' })).status).toBe(404);
  });

  it('turns an exception into a plain 500 with the security headers, never an unhandled throw', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const broken = { fetch: () => Promise.reject(new Error('assets down')) };
      const request = new Request(`${ORIGIN}/about/`, { headers: { Cookie: 'dm_preview=1' } });
      const response = await worker.fetch(request, { ASSETS: broken });
      expect(response.status).toBe(500);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await response.text()).toBe('Internal Server Error');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]?.[0])).toContain('worker_unhandled');
    } finally {
      spy.mockRestore();
    }
  });
});
