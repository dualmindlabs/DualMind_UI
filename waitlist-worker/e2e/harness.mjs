/**
 * End-to-end harness: serves the REAL waitlist Worker (worker.js + server/*.js) on localhost with a
 * real (local, in-memory) D1 database, the built page (dist/) as its static assets, and fake
 * outbound services (Cloudflare Turnstile siteverify, the lead webhook). Nothing here is the
 * production Worker's code path replaced by a stub: the only fakes are what the Worker calls out to.
 *
 * Two instances run side by side, because a Worker either has a Turnstile secret or it has not:
 *   open       http://localhost:8787   no TURNSTILE_SECRET (what production runs today)
 *   protected  http://localhost:8788   TURNSTILE_SECRET set; a token must start with "pass"
 *
 * Both answer the Worker's own routes, plus test controls under /__e2e/ (never part of the Worker):
 *   GET  /__e2e/state          { signups, leads, data_requests, webhook, siteverify }
 *   POST /__e2e/reset          empties the tables and forgets recorded calls and failure switches
 *   POST /__e2e/config         { webhookStatus?: number }    status the lead webhook answers (default 200)
 *   POST /__e2e/break-db       renames the tables so every D1 write fails (a real 500 from the Worker)
 *   POST /__e2e/fix-db         puts them back
 *
 * Request headers the harness understands (it stands in for Cloudflare's edge):
 *   x-e2e-ip      becomes CF-Connecting-IP, which the rate limiter counts. Without it there is no limit.
 *   x-e2e-country becomes request.cf.country
 *
 * Run it: `node e2e/harness.mjs` (after `npm run build`). Playwright starts it itself, see
 * playwright.e2e.config.ts.
 */
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, Response as MfResponse, convertV4MiniflareOptions } from 'miniflare';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(root, 'dist');

export const OPEN_PORT = 8787;
export const PROTECTED_PORT = 8788;
export const WEBHOOK_URL = 'https://hooks.e2e.test/lead';
export const WEBHOOK_TOKEN = 'e2e-webhook-token';
export const TURNSTILE_SECRET = 'e2e-turnstile-secret';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/** The Worker's ASSETS binding: files from dist/, with the `.html` and `/index.html` fallbacks. */
async function serveAsset(request) {
  const { pathname } = new URL(request.url);
  const clean = decodeURIComponent(pathname).replace(/\/+$/, '') || '/';
  const candidates = clean === '/' ? ['index.html'] : [clean.slice(1), `${clean.slice(1)}.html`, `${clean.slice(1)}/index.html`];
  for (const candidate of candidates) {
    const file = path.resolve(DIST, candidate);
    if (!file.startsWith(DIST + path.sep)) continue;
    try {
      const body = await readFile(file);
      return new MfResponse(request.method === 'HEAD' ? null : body, {
        status: 200,
        headers: { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' },
      });
    } catch {
      // try the next candidate
    }
  }
  return new MfResponse('Not found', { status: 404 });
}

async function applyMigrations(db) {
  const dir = path.join(root, 'migrations');
  for (const name of (await readdir(dir)).filter(n => n.endsWith('.sql')).sort()) {
    const sql = (await readFile(path.join(dir, name), 'utf8'))
      .split('\n')
      .filter(line => !line.trim().startsWith('--'))
      .join('\n');
    const statements = sql.split(';').map(s => s.trim()).filter(Boolean);
    await db.batch(statements.map(s => db.prepare(s)));
  }
}

const TABLES = ['signups', 'leads', 'data_requests'];

/** Starts one Worker + server. Returns { port, url, close, mf }. */
export async function startInstance({ port, turnstile }) {
  const recorded = { webhook: [], siteverify: [] };
  const switches = { webhookStatus: 200 };

  // Everything the Worker fetches goes through here instead of the internet.
  async function outbound(request) {
    const url = new URL(request.url);
    if (url.hostname === 'challenges.cloudflare.com' && url.pathname === '/turnstile/v0/siteverify') {
      const form = new URLSearchParams(await request.text());
      const token = form.get('response') ?? '';
      recorded.siteverify.push({ secret: form.get('secret'), response: token, remoteip: form.get('remoteip') });
      const success = form.get('secret') === TURNSTILE_SECRET && token.startsWith('pass');
      return MfResponse.json(success ? { success: true } : { success: false, 'error-codes': ['invalid-input-response'] });
    }
    if (request.url === WEBHOOK_URL) {
      recorded.webhook.push({
        authorization: request.headers.get('authorization'),
        body: await request.json().catch(() => null),
      });
      return new MfResponse('{}', { status: switches.webhookStatus });
    }
    return new MfResponse(`e2e harness: outbound fetch to ${request.url} is not allowed`, { status: 502 });
  }

  // Miniflare 5 has its own options schema; convertV4MiniflareOptions maps the familiar ones.
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modulesRoot: root,
      modules: ['worker.js', 'server/signup.js', 'server/confirm-email.js', 'server/leads.js'].map(p => ({ type: 'ESModule', path: path.join(root, p) })),
      compatibilityDate: '2024-12-01',
      d1Databases: { DB: `e2e-${port}` },
      serviceBindings: { ASSETS: serveAsset },
      outboundService: outbound,
      bindings: {
        LEAD_WEBHOOK_URL: WEBHOOK_URL,
        LEAD_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
        ...(turnstile ? { TURNSTILE_SECRET } : {}),
      },
    }),
  );
  await mf.ready;
  const db = await mf.getD1Database('DB');
  await applyMigrations(db);

  async function state() {
    const rows = {};
    for (const table of TABLES) rows[table] = (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results;
    return { ...rows, ...recorded };
  }

  async function control(request, res, pathname) {
    const json = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const body = request.method === 'POST' ? await readJson(request) : {};
    // The Worker notifies after it has answered (ctx.waitUntil); give that a moment to land.
    if (pathname === '/__e2e/state') {
      await new Promise(resolve => setTimeout(resolve, 150));
      return json(await state());
    }
    if (pathname === '/__e2e/reset') {
      await fixDb(db);
      for (const table of TABLES) await db.prepare(`DELETE FROM ${table}`).run();
      recorded.webhook.length = 0;
      recorded.siteverify.length = 0;
      switches.webhookStatus = 200;
      return json({ ok: true });
    }
    if (pathname === '/__e2e/config') {
      if (typeof body.webhookStatus === 'number') switches.webhookStatus = body.webhookStatus;
      return json({ ok: true });
    }
    if (pathname === '/__e2e/break-db') {
      for (const table of TABLES) await db.prepare(`ALTER TABLE ${table} RENAME TO ${table}_off`).run();
      return json({ ok: true });
    }
    if (pathname === '/__e2e/fix-db') {
      await fixDb(db);
      return json({ ok: true });
    }
    return json({ error: 'unknown control' }, 404);
  }

  const server = createServer(async (request, res) => {
    try {
      const { pathname } = new URL(request.url, `http://localhost:${port}`);
      if (pathname.startsWith('/__e2e/')) return await control(request, res, pathname);

      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (name.startsWith('x-e2e-')) continue;
        headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      const ip = request.headers['x-e2e-ip'];
      if (ip) headers.set('CF-Connecting-IP', String(ip));
      const country = request.headers['x-e2e-country'];
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
      const response = await mf.dispatchFetch(`http://localhost:${port}${request.url}`, {
        method: request.method,
        headers,
        body: hasBody ? await readBuffer(request) : undefined,
        cf: country ? { country: String(country) } : undefined,
        redirect: 'manual',
      });
      const buffer = Buffer.from(await response.arrayBuffer());
      const out = {};
      response.headers.forEach((value, name) => {
        if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(name)) out[name] = value;
      });
      out['content-length'] = String(buffer.length);
      res.writeHead(response.status, out);
      res.end(request.method === 'HEAD' ? undefined : buffer);
    } catch (error) {
      console.error('harness error', error);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(error?.stack ?? error));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  return {
    port,
    url: `http://localhost:${port}`,
    mf,
    async close() {
      await new Promise(resolve => server.close(resolve));
      await mf.dispose();
    },
  };
}

async function fixDb(db) {
  const names = new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results.map(r => r.name));
  for (const table of TABLES) {
    if (names.has(`${table}_off`)) await db.prepare(`ALTER TABLE ${table}_off RENAME TO ${table}`).run();
  }
}

function readBuffer(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

async function readJson(request) {
  const text = (await readBuffer(request)).toString('utf8');
  return text ? JSON.parse(text) : {};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const open = await startInstance({ port: OPEN_PORT, turnstile: false });
  const guarded = await startInstance({ port: PROTECTED_PORT, turnstile: true });
  console.log(`e2e harness ready: ${open.url} (open), ${guarded.url} (Turnstile secret set)`);
  const stop = async () => {
    await Promise.allSettled([open.close(), guarded.close()]);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
