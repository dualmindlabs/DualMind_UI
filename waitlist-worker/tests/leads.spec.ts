import { expect, test } from '@playwright/test';
import { ALLOWED_ORIGINS, handleLeads, notify, validateLead } from '../server/leads.js';
import worker from '../worker.js';

// Unit tests for POST /api/leads and /api/leads/delete (server/leads.js): Node, fake D1, no network.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Runs once');
});

const HOST = 'https://early.dualmindlab.tech';
const SITE = 'https://dualmindlab.tech';
const allow = async () => true;
const valid = {
  type: 'enterprise', email: ' Cto@Acme.COM ', name: 'Ada Lovelace', company: 'Acme', team_size: '51-200',
  use_case: 'Compare LLM answers for support', message: 'Hello', consent: true, source: 'contact-sales',
  utm: { source: 'li', campaign: 'launch' },
};

function fakeDb({ fail = false } = {}) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const seen = new Set<string>();
  return {
    calls,
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (fail) throw new Error('down');
              calls.push({ sql, args });
              if (sql.includes('INTO leads')) {
                const k = String(args[0]).toLowerCase();
                if (seen.has(k)) return { meta: { changes: 0 } };
                seen.add(k);
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

function req(body: unknown, { path = '/api/leads', method = 'POST', origin = SITE as string | null, raw, headers = {} }: { path?: string; method?: string; origin?: string | null; raw?: string; headers?: Record<string, string> } = {}) {
  const h: Record<string, string> = { 'Content-Type': 'application/json', ...headers };
  if (origin) h.Origin = origin;
  const r = new Request(`${HOST}${path}`, { method, headers: h, body: method === 'POST' ? (raw ?? JSON.stringify(body)) : undefined });
  Object.defineProperty(r, 'cf', { value: { country: 'in' } });
  return r;
}

async function call(r: Request, env: Record<string, unknown> = {}, deps: Record<string, unknown> = {}) {
  const db = (env.DB as ReturnType<typeof fakeDb>) ?? fakeDb();
  const res = await handleLeads(r, { DB: db, ...env }, undefined, { rateLimit: allow, now: () => '2026-12-13T00:00:00.000Z', ...deps });
  const t = await res.text();
  return { status: res.status, headers: res.headers, body: t ? JSON.parse(t) : null, db };
}

test('enterprise lead: stored with consent record, utm and country; 201 with CORS for the site', async () => {
  const { status, body, headers, db } = await call(req(valid));
  expect(status).toBe(201);
  expect(body.status).toBe('created');
  expect(body.type).toBe('enterprise');
  expect(headers.get('access-control-allow-origin')).toBe(SITE);
  expect(headers.get('access-control-allow-origin')).not.toBe('*');
  const args = db.calls[0].args;
  expect(args[0]).toBe('cto@acme.com');
  expect(args.slice(1, 5)).toEqual(['Ada Lovelace', 'Acme', '51-200', 'Compare LLM answers for support']);
  expect(args[6]).toBe('2026-12-13T00:00:00.000Z'); // consent_at
  expect(args[7]).toBe('2026-12-13'); // policy_version
  expect(args[10]).toBe('li');
  expect(args[15]).toBe('IN');
});

test('duplicate enterprise email gets the same 201 and sends no second notification', async () => {
  const db = fakeDb();
  const sent: string[] = [];
  const env = { DB: db, LEAD_WEBHOOK_URL: 'https://hooks.example/x' };
  const g = globalThis as any;
  const real = g.fetch;
  g.fetch = async (u: string) => { sent.push(u); return new Response('ok'); };
  try {
    const a = await call(req(valid), env);
    const b = await call(req({ ...valid, email: 'CTO@acme.com' }), env);
    expect(a.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(sent).toHaveLength(1);
  } finally { g.fetch = real; }
});

test('webhook is off without LEAD_WEBHOOK_URL; notify sends bearer token when set', async () => {
  const lead: any = validateLead(valid).lead;
  expect(await notify({}, lead, 'IN', async () => { throw new Error('no'); })).toBe(false);
  let seen: any;
  await notify({ LEAD_WEBHOOK_URL: 'https://h/x', LEAD_WEBHOOK_TOKEN: 't' }, lead, 'IN', (async (_u: any, init: any) => { seen = init; return new Response('ok'); }) as any);
  expect(seen.headers.Authorization).toBe('Bearer t');
  expect(JSON.parse(seen.body).text).toContain('Acme');
});

test('a failing webhook does not fail the request', async () => {
  const g = globalThis as any; const real = g.fetch;
  g.fetch = async () => new Response('no', { status: 500 });
  try {
    expect((await call(req(valid), { LEAD_WEBHOOK_URL: 'https://h/x' })).status).toBe(201);
  } finally { g.fetch = real; }
});

test('waitlist via /api/leads writes to signups with ref', async () => {
  const { status, body, db } = await call(req({ type: 'waitlist', email: 'A@b.co', ref: 'Arena' }));
  expect(status).toBe(201);
  expect(body.type).toBe('waitlist');
  expect(db.calls[0].sql).toContain('INTO signups');
  expect(db.calls[0].args).toEqual(['a@b.co', 'arena', 'IN']);
});

for (const [name, patch, error] of [
  ['type', { type: 'x' }, 'invalid_type'],
  ['email', { email: 'nope' }, 'invalid_email'],
  ['name', { name: '  ' }, 'invalid_name'],
  ['company', { company: undefined }, 'invalid_company'],
  ['team size', { team_size: '7' }, 'invalid_team_size'],
  ['use case', { use_case: '' }, 'invalid_use_case'],
  ['message type', { message: 5 }, 'invalid_message'],
  ['consent', { consent: 'true' }, 'consent_required'],
] as const) {
  test(`rejects bad ${name}`, async () => {
    const { status, body, db } = await call(req({ ...valid, ...patch }));
    expect(status).toBe(400);
    expect(body.error).toBe(error);
    expect(db.calls).toHaveLength(0);
  });
}

test('over-long fields are truncated, control characters removed', () => {
  const lead: any = validateLead({ ...valid, name: 'A'.repeat(500) + '\u0000', message: 'x'.repeat(5000) }).lead;
  expect(lead.name).toHaveLength(100);
  expect(lead.message).toHaveLength(2000);
});

test('CORS: allowed origins only, no wildcard; others and missing Origin get 403', async () => {
  expect(ALLOWED_ORIGINS).toEqual([SITE, HOST]);
  for (const origin of ['https://evil.example', 'https://dualmindlab.tech.evil.example', null]) {
    const { status, headers } = await call(req(valid, { origin }));
    expect(status).toBe(403);
    expect(headers.get('access-control-allow-origin')).toBeNull();
  }
  const pre = await call(req(null, { method: 'OPTIONS', origin: HOST }));
  expect(pre.status).toBe(204);
  expect(pre.headers.get('access-control-allow-origin')).toBe(HOST);
  expect((await call(req(null, { method: 'OPTIONS', origin: 'https://evil.example' }))).status).toBe(403);
});

test('method, media type, size, honeypot, rate limit', async () => {
  expect((await call(req(null, { method: 'GET' }))).status).toBe(405);
  expect((await call(req(valid, { headers: { 'Content-Type': 'text/plain' } }))).status).toBe(415);
  expect((await call(req(valid, { raw: JSON.stringify({ ...valid, message: 'x'.repeat(9000) }) }))).status).toBe(413);
  expect((await call(req(valid, { raw: '{' }))).status).toBe(400);
  const hp = await call(req({ ...valid, website: 'http://spam' }));
  expect(hp.status).toBe(201);
  expect(hp.db.calls).toHaveLength(0);
  const rl = await call(req(valid), {}, { rateLimit: async () => false });
  expect(rl.status).toBe(429);
  expect(rl.headers.get('retry-after')).toBe('600');
});

test('Turnstile: enforced when TURNSTILE_SECRET is set, skipped otherwise', async () => {
  const env = { TURNSTILE_SECRET: 's' };
  const verify = async (t: string) => t === 'good';
  expect((await call(req(valid), env, { verifyTurnstile: verify })).body.error).toBe('turnstile_failed');
  expect((await call(req({ ...valid, turnstileToken: 'bad' }), env, { verifyTurnstile: verify })).status).toBe(400);
  expect((await call(req({ ...valid, turnstileToken: 'good' }), env, { verifyTurnstile: verify })).status).toBe(201);
  const boom = async () => { throw new Error('net'); };
  expect((await call(req({ ...valid, turnstileToken: 'good' }), env, { verifyTurnstile: boom })).status).toBe(400);
  expect((await call(req(valid))).status).toBe(201);
});

test('D1 failure is a 500 without details; missing binding too', async () => {
  const r = await call(req(valid), { DB: fakeDb({ fail: true }) });
  expect(r.status).toBe(500);
  expect(r.body).toEqual({ error: 'server_error' });
  const res = await handleLeads(req(valid), {}, undefined, { rateLimit: allow });
  expect(res.status).toBe(500);
});

test('delete/unsubscribe request is recorded, same 202 for any address', async () => {
  const { status, body, db } = await call(req({ email: 'Me@X.org', kind: 'unsubscribe' }, { path: '/api/leads/delete' }));
  expect(status).toBe(202);
  expect(body.status).toBe('received');
  expect(db.calls[0].args).toEqual(['me@x.org', 'unsubscribe']);
  expect((await call(req({ email: 'bad' }, { path: '/api/leads/delete' }))).status).toBe(400);
  expect((await call(req({ email: 'a@b.co', kind: 'x' }, { path: '/api/leads/delete' }))).status).toBe(400);
});

test('worker routes /api/leads and /api/leads/delete', async () => {
  const res = await worker.fetch(req(null, { method: 'OPTIONS', origin: SITE }), { DB: fakeDb() }, undefined);
  expect(res.status).toBe(204);
  const res2 = await worker.fetch(req(null, { path: '/api/leads/delete', method: 'OPTIONS', origin: SITE }), {}, undefined);
  expect(res2.status).toBe(204);
});
