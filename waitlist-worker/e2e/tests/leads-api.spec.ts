import { expect, test, type APIRequestContext } from '@playwright/test';
import { EARLY, OPEN, PROTECTED, SITE, control, freshIp, getState, reset } from './support';

// POST /api/leads and /api/leads/delete over real HTTP against the real Worker and a real (local)
// D1. The request bodies are the ones the marketing site sends (dualmindlab.tech: waitlist,
// contact-sales and "delete my data" forms, see its lib/leads.ts), so this is the contract between
// the two. Turnstile and the lead webhook are fake services behind the Worker (e2e/harness.mjs).
// The browser side of the marketing forms is covered in that repository's own checks.

test.describe.configure({ mode: 'serial' });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'HTTP contract: runs once');
});

/** What the contact-sales form posts (components/lead/enterprise-form.tsx plus lib/leads.ts). */
const contactSales = (over: Record<string, unknown> = {}) => ({
  type: 'enterprise',
  name: 'Grace Hopper',
  email: 'grace@navy.example',
  company: 'Compilers Inc',
  team_size: '51-200',
  use_case: 'Choosing between AI models for a product',
  message: 'We would like to compare four models on support tickets.',
  consent: true,
  website: '',
  source: 'landing-contact-sales',
  utm: { source: 'linkedin', campaign: 'launch' },
  consentPolicyVersion: '2026-12-13',
  ...over,
});

/** What the landing page's waitlist form posts. */
const waitlist = (over: Record<string, unknown> = {}) => ({
  type: 'waitlist',
  email: 'ada@example.com',
  website: '',
  source: 'landing-hero',
  utm: {},
  consentPolicyVersion: '2026-12-13',
  ...over,
});

type Post = { origin?: string | null; ip?: string | null; path?: string; headers?: Record<string, string> };

function post(request: APIRequestContext, base: string, data: unknown, { origin = SITE, ip = freshIp(), path = '/api/leads', headers = {} }: Post = {}) {
  const h: Record<string, string> = { ...headers };
  if (origin) h.Origin = origin;
  if (ip) h['x-e2e-ip'] = ip;
  return request.post(`${base}${path}`, { headers: h, data: data as object });
}

async function raw(request: APIRequestContext, base: string, body: string, contentType = 'application/json') {
  return request.post(`${base}/api/leads`, {
    headers: { Origin: SITE, 'Content-Type': contentType, 'x-e2e-ip': freshIp() },
    data: body,
  });
}

test.describe('Worker without a Turnstile secret (what production runs today)', () => {
  test.beforeEach(async ({ request }) => {
    await reset(request, OPEN);
  });

  test('contact-sales: stored with consent, source and UTM; the team is notified once; CORS names the site', async ({ request }) => {
    const response = await post(request, OPEN, contactSales());
    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({ status: 'created', type: 'enterprise' });
    expect(response.headers()['access-control-allow-origin']).toBe(SITE);
    expect(response.headers()['access-control-allow-origin']).not.toBe('*');
    expect(response.headers()['cache-control']).toBe('no-store');

    const { leads, signups, webhook } = await getState(request, OPEN);
    expect(signups).toEqual([]);
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      type: 'enterprise',
      email: 'grace@navy.example',
      name: 'Grace Hopper',
      company: 'Compilers Inc',
      team_size: '51-200',
      use_case: 'Choosing between AI models for a product',
      message: 'We would like to compare four models on support tickets.',
      policy_version: '2026-12-13',
      source: 'landing-contact-sales',
      utm_source: 'linkedin',
      utm_campaign: 'launch',
    });
    expect(String(leads[0].consent_at)).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(webhook).toHaveLength(1);
    expect(webhook[0].authorization).toBe('Bearer e2e-webhook-token');
    expect(webhook[0].body?.text).toContain('Grace Hopper <grace@navy.example>, Compilers Inc (51-200)');
  });

  test('the same contact-sales email again gets the same answer, one row and no second notification', async ({ request }) => {
    expect((await post(request, OPEN, contactSales())).status()).toBe(201);
    const again = await post(request, OPEN, contactSales({ email: 'GRACE@navy.example', name: 'Someone Else' }));
    expect(again.status()).toBe(201);
    const { leads, webhook } = await getState(request, OPEN);
    expect(leads).toHaveLength(1);
    expect(leads[0].name).toBe('Grace Hopper');
    expect(webhook).toHaveLength(1);
  });

  test('a failing webhook never loses the lead or changes the answer', async ({ request }) => {
    await control(request, OPEN, 'config', { webhookStatus: 500 });
    const response = await post(request, OPEN, contactSales());
    expect(response.status()).toBe(201);
    const { leads, webhook } = await getState(request, OPEN);
    expect(leads).toHaveLength(1);
    expect(webhook).toHaveLength(1);
  });

  test('landing waitlist form: goes to the same signups table as the waitlist page', async ({ request }) => {
    const response = await post(request, OPEN, waitlist({ email: ' Ada@Example.com ' }));
    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({ status: 'created', type: 'waitlist', message: "You're on the list." });
    expect(response.headers()['access-control-allow-origin']).toBe(SITE);
    const { signups, leads, webhook } = await getState(request, OPEN);
    expect(leads).toEqual([]);
    expect(webhook).toEqual([]);
    expect(signups).toHaveLength(1);
    expect(signups[0]).toMatchObject({ email: 'ada@example.com', ref: 'landing-hero' });
    // The early. page may call it too.
    expect((await post(request, OPEN, waitlist({ email: 'ada@example.com' }), { origin: EARLY })).status()).toBe(201);
    expect((await getState(request, OPEN)).signups).toHaveLength(1);
  });

  const invalid: [string, Record<string, unknown>, string][] = [
    ['unknown type', { type: 'partner' }, 'invalid_type'],
    ['missing type', { type: undefined }, 'invalid_type'],
    ['missing email', { email: undefined }, 'invalid_email'],
    ['email without a dot in the domain', { email: 'a@b' }, 'invalid_email'],
    ['email that is not text', { email: 42 }, 'invalid_email'],
    ['blank name', { name: '   ' }, 'invalid_name'],
    ['blank company', { company: '' }, 'invalid_company'],
    ['team size not on the list', { team_size: '5-6' }, 'invalid_team_size'],
    ['no team size', { team_size: '' }, 'invalid_team_size'],
    ['blank use case', { use_case: ' ' }, 'invalid_use_case'],
    ['message that is not text', { message: { a: 1 } }, 'invalid_message'],
    ['no consent', { consent: false }, 'consent_required'],
    ['consent as the string the form field gives', { consent: 'on' }, 'consent_required'],
  ];
  for (const [name, over, error] of invalid) {
    test(`validation: ${name} is refused with ${error} and nothing is stored`, async ({ request }) => {
      const response = await post(request, OPEN, contactSales(over));
      expect(response.status()).toBe(400);
      expect(await response.json()).toEqual({ error });
      expect(response.headers()['access-control-allow-origin']).toBe(SITE);
      const state = await getState(request, OPEN);
      expect(state.leads).toEqual([]);
      expect(state.signups).toEqual([]);
      expect(state.webhook).toEqual([]);
    });
  }

  test('text is cleaned: control characters become spaces, long values are cut to their limits', async ({ request }) => {
    const response = await post(
      request,
      OPEN,
      contactSales({ name: `  Grace\u0000\u0007   Hopper ${'x'.repeat(200)}`, company: 'A'.repeat(500), message: `line1\nline2\u0000${'m'.repeat(2500)}` }),
    );
    expect(response.status()).toBe(201);
    const [lead] = (await getState(request, OPEN)).leads;
    expect(String(lead.name).length).toBe(100);
    expect(String(lead.name)).toMatch(/^Grace Hopper x+$/);
    expect(String(lead.company)).toHaveLength(120);
    expect(String(lead.message).length).toBe(2000);
    expect(String(lead.message)).toContain('line1\nline2');
    expect(String(lead.message)).not.toContain('\u0000');
  });

  test('a bot that fills the hidden field gets a normal answer and nothing is stored or sent', async ({ request }) => {
    const response = await post(request, OPEN, contactSales({ website: 'http://spam.example' }));
    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({ status: 'created' });
    const state = await getState(request, OPEN);
    expect(state.leads).toEqual([]);
    expect(state.webhook).toEqual([]);
  });

  test('origins: other sites, and requests without an Origin, are refused without CORS headers', async ({ request }) => {
    for (const origin of ['https://evil.example', 'https://dualmindlab.tech.evil.example', 'http://dualmindlab.tech', null]) {
      const response = await post(request, OPEN, contactSales(), { origin });
      expect(response.status(), String(origin)).toBe(403);
      expect(await response.json()).toEqual({ error: 'forbidden_origin' });
      expect(response.headers()['access-control-allow-origin']).toBeUndefined();
    }
    expect((await getState(request, OPEN)).leads).toEqual([]);
  });

  test('preflight: the site and the early page may ask, anyone else may not', async ({ request }) => {
    for (const origin of [SITE, EARLY]) {
      const response = await request.fetch(`${OPEN}/api/leads`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
      });
      expect(response.status()).toBe(204);
      expect(response.headers()['access-control-allow-origin']).toBe(origin);
      expect(response.headers()['access-control-allow-methods']).toContain('POST');
      expect(response.headers()['access-control-allow-headers']).toContain('Content-Type');
      expect(response.headers().vary).toContain('Origin');
    }
    const evil = await request.fetch(`${OPEN}/api/leads`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    expect(evil.status()).toBe(403);
    expect(evil.headers()['access-control-allow-origin']).toBeUndefined();
  });

  test('wrong method, content type, size and JSON are refused with the right status', async ({ request }) => {
    const get = await request.get(`${OPEN}/api/leads`, { headers: { Origin: SITE } });
    expect(get.status()).toBe(405);
    expect(get.headers().allow).toContain('POST');
    expect((await raw(request, OPEN, 'name=x', 'text/plain')).status()).toBe(415);
    expect((await raw(request, OPEN, '{not json')).status()).toBe(400);
    expect((await raw(request, OPEN, '[]')).status()).toBe(400);
    expect((await raw(request, OPEN, 'null')).status()).toBe(400);
    const big = await post(request, OPEN, contactSales({ message: 'x'.repeat(9000) }));
    expect(big.status()).toBe(413);
    expect(await big.json()).toEqual({ error: 'too_large' });
    expect((await getState(request, OPEN)).leads).toEqual([]);
  });

  test('rate limit: the sixth try from one network in ten minutes is refused, other networks are not', async ({ request }) => {
    const ip = freshIp();
    for (let i = 0; i < 5; i += 1) {
      const r = await post(request, OPEN, waitlist({ email: `n${i}@example.com` }), { ip });
      expect(r.status()).toBe(201);
    }
    const limited = await post(request, OPEN, waitlist({ email: 'n6@example.com' }), { ip });
    expect(limited.status()).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
    expect(limited.headers()['retry-after']).toBe('600');
    expect(limited.headers()['access-control-allow-origin']).toBe(SITE);
    expect((await post(request, OPEN, waitlist({ email: 'n7@example.com' }))).status()).toBe(201);
    expect((await getState(request, OPEN)).signups.map(s => s.email)).not.toContain('n6@example.com');
  });

  test('when the database fails the answer is a plain 500, and the next try works once it is back', async ({ request }) => {
    await control(request, OPEN, 'break-db');
    try {
      const response = await post(request, OPEN, contactSales());
      expect(response.status()).toBe(500);
      expect(await response.json()).toEqual({ error: 'server_error' });
      expect(response.headers()['access-control-allow-origin']).toBe(SITE);
      expect((await post(request, OPEN, waitlist())).status()).toBe(500);
      expect((await post(request, OPEN, { email: 'a@example.com' }, { path: '/api/leads/delete' })).status()).toBe(500);
    } finally {
      await control(request, OPEN, 'fix-db');
    }
    expect((await post(request, OPEN, contactSales())).status()).toBe(201);
    const state = await getState(request, OPEN);
    expect(state.leads).toHaveLength(1);
    expect(state.webhook).toHaveLength(1);
  });

  test('delete my data: a request is recorded and the answer is the same for anyone', async ({ request }) => {
    expect((await post(request, OPEN, contactSales())).status()).toBe(201);
    for (const email of ['grace@navy.example', 'nobody@example.com']) {
      const response = await post(request, OPEN, { email, kind: 'delete' }, { path: '/api/leads/delete' });
      expect(response.status()).toBe(202);
      expect(await response.json()).toMatchObject({ status: 'received' });
      expect(response.headers()['access-control-allow-origin']).toBe(SITE);
    }
    const unsub = await post(request, OPEN, { email: 'grace@navy.example', kind: 'unsubscribe' }, { path: '/api/leads/delete' });
    expect(unsub.status()).toBe(202);
    const { data_requests, leads } = await getState(request, OPEN);
    expect(data_requests.map(r => [r.email, r.kind, r.processed_at])).toEqual([
      ['grace@navy.example', 'delete', null],
      ['nobody@example.com', 'delete', null],
      ['grace@navy.example', 'unsubscribe', null],
    ]);
    // A request never deletes anything by itself.
    expect(leads).toHaveLength(1);
  });

  test('delete my data: bad email, unknown kind, wrong origin and the hidden field', async ({ request }) => {
    const del = { path: '/api/leads/delete' };
    const bad = await post(request, OPEN, { email: 'nope' }, del);
    expect([bad.status(), await bad.json()]).toEqual([400, { error: 'invalid_email' }]);
    const kind = await post(request, OPEN, { email: 'a@example.com', kind: 'purge' }, del);
    expect([kind.status(), await kind.json()]).toEqual([400, { error: 'invalid_kind' }]);
    const evil = await post(request, OPEN, { email: 'a@example.com' }, { ...del, origin: 'https://evil.example' });
    expect(evil.status()).toBe(403);
    const bot = await post(request, OPEN, { email: 'a@example.com', website: 'spam' }, del);
    expect(bot.status()).toBe(201);
    expect((await getState(request, OPEN)).data_requests).toEqual([]);
  });

  test('unknown API paths answer JSON 404, and the page still comes from the same Worker', async ({ request }) => {
    const missing = await request.get(`${OPEN}/api/nope`);
    expect(missing.status()).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });
    const page = await request.get(`${OPEN}/`);
    expect(page.status()).toBe(200);
    expect(await page.text()).toContain('id="email"');
    const unknown = await request.get(`${OPEN}/no-such-page`);
    expect(unknown.status()).toBe(404);
    expect(unknown.headers()['x-robots-tag']).toBe('noindex');
  });
});

test.describe('Worker with a Turnstile secret', () => {
  test.beforeEach(async ({ request }) => {
    await reset(request, PROTECTED);
  });

  test('a lead without a token, or with a failing one, is refused and not stored or announced', async ({ request }) => {
    const none = await post(request, PROTECTED, contactSales());
    expect([none.status(), await none.json()]).toEqual([400, { error: 'turnstile_failed' }]);
    const bad = await post(request, PROTECTED, contactSales({ turnstileToken: 'fail-token' }));
    expect([bad.status(), await bad.json()]).toEqual([400, { error: 'turnstile_failed' }]);
    const empty = await post(request, PROTECTED, contactSales({ turnstileToken: '' }));
    expect(empty.status()).toBe(400);
    const notText = await post(request, PROTECTED, waitlist({ turnstileToken: 123 }));
    expect(notText.status()).toBe(400);
    const state = await getState(request, PROTECTED);
    expect(state.leads).toEqual([]);
    expect(state.signups).toEqual([]);
    expect(state.webhook).toEqual([]);
    // The two real attempts reached siteverify; the empty and non-text tokens never did.
    expect(state.siteverify.map(s => s.response)).toEqual(['fail-token']);
  });

  test('a passing token is verified with the secret and the client address, then the lead is stored', async ({ request }) => {
    const ip = freshIp();
    const response = await post(request, PROTECTED, contactSales({ turnstileToken: 'pass-abc' }), { ip });
    expect(response.status()).toBe(201);
    const state = await getState(request, PROTECTED);
    expect(state.leads).toHaveLength(1);
    expect(state.webhook).toHaveLength(1);
    expect(state.siteverify).toEqual([{ secret: 'e2e-turnstile-secret', response: 'pass-abc', remoteip: ip }]);
    // The same goes for the waitlist type.
    expect((await post(request, PROTECTED, waitlist({ turnstileToken: 'pass-xyz' }))).status()).toBe(201);
    expect((await getState(request, PROTECTED)).signups).toHaveLength(1);
  });

  test('a lead that fails validation is refused before Turnstile is asked', async ({ request }) => {
    const response = await post(request, PROTECTED, contactSales({ email: 'nope', turnstileToken: 'pass-abc' }));
    expect([response.status(), await response.json()]).toEqual([400, { error: 'invalid_email' }]);
    expect((await getState(request, PROTECTED)).siteverify).toEqual([]);
  });

  test('the hidden field is checked first: a bot gets a normal answer and costs no Turnstile call', async ({ request }) => {
    const response = await post(request, PROTECTED, contactSales({ website: 'spam' }));
    expect(response.status()).toBe(201);
    const state = await getState(request, PROTECTED);
    expect(state.leads).toEqual([]);
    expect(state.siteverify).toEqual([]);
  });

  test('delete my data needs a passing token too', async ({ request }) => {
    const del = { path: '/api/leads/delete' };
    const none = await post(request, PROTECTED, { email: 'a@example.com' }, del);
    expect([none.status(), await none.json()]).toEqual([400, { error: 'turnstile_failed' }]);
    const bad = await post(request, PROTECTED, { email: 'a@example.com', turnstileToken: 'fail' }, del);
    expect(bad.status()).toBe(400);
    expect((await getState(request, PROTECTED)).data_requests).toEqual([]);
    const ok = await post(request, PROTECTED, { email: 'a@example.com', kind: 'unsubscribe', turnstileToken: 'pass-1' }, del);
    expect(ok.status()).toBe(202);
    expect((await getState(request, PROTECTED)).data_requests.map(r => [r.email, r.kind])).toEqual([['a@example.com', 'unsubscribe']]);
  });
});
