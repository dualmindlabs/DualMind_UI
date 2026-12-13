/**
 * Lead capture API (see README "Leads API" for the full contract).
 *
 *   POST    /api/leads          { type: "waitlist" | "enterprise", ... }
 *   POST    /api/leads/delete   { email, kind?: "delete" | "unsubscribe" }   GDPR / DPDP request
 *   OPTIONS both                CORS preflight
 *
 * /api/signup (server/signup.js) is unchanged and stays the same-origin waitlist endpoint. This one
 * is for the marketing site (https://dualmindlab.tech) as well as this page, so it speaks CORS, but
 * only for ALLOWED_ORIGINS (never a wildcard).
 *
 * Storage: type=waitlist goes to the existing D1 table `signups` (same list as /api/signup);
 * type=enterprise goes to `leads` (migrations/0002_leads.sql). No IP address or user agent is stored.
 *
 * Config (all optional, all names only; set with `wrangler secret put` / dashboard):
 *   TURNSTILE_SECRET    secret key; when set, every lead needs a valid `turnstileToken`
 *   LEAD_WEBHOOK_URL    when set, each NEW enterprise lead is POSTed there as {"text": "..."}
 *   LEAD_WEBHOOK_TOKEN  optional; sent as `Authorization: Bearer <token>` to the webhook
 *   POLICY_VERSION      privacy policy version recorded with the consent (default POLICY_VERSION below)
 */
import { clientKey, normaliseEmail, sanitiseRef, HONEYPOT_FIELD } from './signup.js';

export const ALLOWED_ORIGINS = Object.freeze(['https://dualmindlab.tech', 'https://early.dualmindlab.tech']);
export const ALLOWED_HOSTS = Object.freeze(['early.dualmindlab.tech', 'localhost', '127.0.0.1']);
export const POLICY_VERSION = '2026-12-13';
export const MAX_BODY_BYTES = 8192;
export const RATE_LIMIT = { max: 5, windowSeconds: 600 };
export const TEAM_SIZES = Object.freeze(['1-10', '11-50', '51-200', '201-1000', '1000+']);
export const LIMITS = Object.freeze({ name: 100, company: 120, use_case: 200, message: 2000, utm: 100 });
const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const SLUG = /^[a-z0-9][a-z0-9._-]{0,99}$/;

const INSERT_ENTERPRISE = `INSERT INTO leads (type, email, name, company, team_size, use_case, message, consent_at,
  policy_version, source, ref, utm_source, utm_medium, utm_campaign, utm_term, utm_content, country)
  VALUES ('enterprise', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email, type) DO NOTHING`;
const INSERT_WAITLIST =
  'INSERT INTO signups (email, ref, country, user_agent) VALUES (?, ?, ?, NULL) ON CONFLICT(email) DO NOTHING';
const INSERT_REQUEST = 'INSERT INTO data_requests (email, kind) VALUES (?, ?)';

export function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

/** Strips control characters, collapses whitespace, trims. Returns '' for non-strings. */
export function cleanText(value, max, { multiline = false } = {}) {
  if (typeof value !== 'string') return '';
  let text = value.normalize('NFC').replace(multiline ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, ' ');
  text = multiline ? text.replace(/[ \t]+/g, ' ') : text.replace(/\s+/g, ' ');
  return text.trim().slice(0, max);
}

function slug(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase();
  return SLUG.test(s) ? s : null;
}

/** Validates a body. Returns { lead } or { error: 'invalid_<field>' }. */
export function validateLead(body) {
  const type = body.type;
  if (type !== 'waitlist' && type !== 'enterprise') return { error: 'invalid_type' };
  const email = normaliseEmail(body.email);
  if (!email) return { error: 'invalid_email' };
  const utmIn = body.utm && typeof body.utm === 'object' && !Array.isArray(body.utm) ? body.utm : {};
  const utm = {};
  for (const key of ['source', 'medium', 'campaign', 'term', 'content']) {
    const raw = utmIn[key] ?? body[`utm_${key}`];
    utm[key] = typeof raw === 'string' ? cleanText(raw, LIMITS.utm) || null : null;
  }
  const lead = { type, email, source: slug(body.source), ref: sanitiseRef(body.ref), utm };
  if (type === 'waitlist') return { lead };

  lead.name = cleanText(body.name, LIMITS.name);
  if (!lead.name) return { error: 'invalid_name' };
  lead.company = cleanText(body.company, LIMITS.company);
  if (!lead.company) return { error: 'invalid_company' };
  if (!TEAM_SIZES.includes(body.team_size)) return { error: 'invalid_team_size' };
  lead.team_size = body.team_size;
  lead.use_case = cleanText(body.use_case, LIMITS.use_case);
  if (!lead.use_case) return { error: 'invalid_use_case' };
  if (body.message != null && typeof body.message !== 'string') return { error: 'invalid_message' };
  lead.message = cleanText(body.message ?? '', LIMITS.message, { multiline: true }) || null;
  if (body.consent !== true) return { error: 'consent_required' };
  return { lead };
}

export async function handleLeads(request, env, ctx, deps = {}) {
  const url = new URL(request.url);
  const cors = corsHeaders(request);
  const reply = (data, status, extra = {}) => json(data, status, { ...cors, ...extra });
  const rateLimit = deps.rateLimit ?? cacheRateLimit;
  const verifyTurnstile = deps.verifyTurnstile ?? siteverify;
  const now = deps.now ?? (() => new Date().toISOString());
  const isDelete = url.pathname === '/api/leads/delete';

  if (!ALLOWED_HOSTS.includes(url.hostname)) return reply({ error: 'forbidden_origin' }, 403);
  if (request.method === 'OPTIONS') {
    return Object.keys(cors).length
      ? new Response(null, { status: 204, headers: { ...cors, 'Cache-Control': 'no-store' } })
      : reply({ error: 'forbidden_origin' }, 403);
  }
  if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405, { Allow: 'POST, OPTIONS' });
  if (!Object.keys(cors).length) return reply({ error: 'forbidden_origin' }, 403);
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return reply({ error: 'unsupported_media_type' }, 415);
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) return reply({ error: 'too_large' }, 413);

  try {
    if (!(await rateLimit(request, url, isDelete ? 'lead-delete' : 'lead'))) {
      return reply({ error: 'rate_limited' }, 429, { 'Retry-After': String(RATE_LIMIT.windowSeconds) });
    }
  } catch (error) {
    console.error('leads rate limit check failed', error);
  }

  const text = await readBody(request, MAX_BODY_BYTES);
  if (text === null) return reply({ error: 'too_large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return reply({ error: 'invalid_body' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'invalid_body' }, 400);

  const honeypot = body[HONEYPOT_FIELD];
  if (typeof honeypot === 'string' && honeypot.trim() !== '') return reply(ok(body.type), 201);

  if (!env?.DB) {
    console.error('leads: the DB (D1) binding is missing');
    return reply({ error: 'server_error' }, 500);
  }

  if (isDelete) return handleDelete(body, env, reply, verifyTurnstile);

  const { lead, error } = validateLead(body);
  if (error) return reply({ error }, 400);

  if (env.TURNSTILE_SECRET) {
    const token = body.turnstileToken;
    const pass =
      typeof token === 'string' && token.length > 0 && token.length <= 2048
        ? await verifyTurnstile(token, env.TURNSTILE_SECRET, request.headers.get('CF-Connecting-IP')).catch(() => false)
        : false;
    if (!pass) return reply({ error: 'turnstile_failed' }, 400);
  }

  const rawCountry = request.cf?.country;
  const country = typeof rawCountry === 'string' && /^[A-Z0-9]{2}$/i.test(rawCountry) ? rawCountry.toUpperCase() : null;
  try {
    if (lead.type === 'waitlist') {
      await env.DB.prepare(INSERT_WAITLIST).bind(lead.email, lead.ref ?? lead.source, country).run();
      return reply(ok('waitlist'), 201);
    }
    const u = lead.utm;
    const result = await env.DB.prepare(INSERT_ENTERPRISE)
      .bind(lead.email, lead.name, lead.company, lead.team_size, lead.use_case, lead.message, now(),
        env.POLICY_VERSION || POLICY_VERSION, lead.source, lead.ref, u.source, u.medium, u.campaign, u.term, u.content, country)
      .run();
    // Same answer for a new and a known email (no enumeration); only a new lead notifies.
    if (result?.meta?.changes > 0) {
      const task = notify(env, lead, country).catch(e => console.error('lead notification failed', e));
      if (ctx?.waitUntil) ctx.waitUntil(task);
      else await task;
    }
    return reply(ok('enterprise'), 201);
  } catch (error) {
    console.error('leads: D1 insert failed', error);
    return reply({ error: 'server_error' }, 500);
  }
}

async function handleDelete(body, env, reply, verifyTurnstile) {
  const email = normaliseEmail(body.email);
  if (!email) return reply({ error: 'invalid_email' }, 400);
  const kind = body.kind === undefined ? 'delete' : body.kind;
  if (kind !== 'delete' && kind !== 'unsubscribe') return reply({ error: 'invalid_kind' }, 400);
  if (env.TURNSTILE_SECRET) {
    const token = body.turnstileToken;
    const pass = typeof token === 'string' && token && token.length <= 2048 ? await verifyTurnstile(token, env.TURNSTILE_SECRET, null).catch(() => false) : false;
    if (!pass) return reply({ error: 'turnstile_failed' }, 400);
  }
  try {
    await env.DB.prepare(INSERT_REQUEST).bind(email, kind).run();
    // Always the same answer, whether or not we hold data for this address.
    return reply({ status: 'received', message: 'Your request was received and will be processed within 30 days.' }, 202);
  } catch (error) {
    console.error('leads: data request insert failed', error);
    return reply({ error: 'server_error' }, 500);
  }
}

function ok(type) {
  return {
    status: 'created',
    type: type === 'enterprise' ? 'enterprise' : 'waitlist',
    message:
      type === 'enterprise'
        ? 'Thanks. Our team will reach out by email shortly.'
        : "You're on the list.",
  };
}

/** Posts a Slack/Discord-style message to LEAD_WEBHOOK_URL. Off (no-op) until that is set. */
export async function notify(env, lead, country, fetchImpl = fetch) {
  if (!env.LEAD_WEBHOOK_URL) return false;
  const headers = { 'Content-Type': 'application/json' };
  if (env.LEAD_WEBHOOK_TOKEN) headers.Authorization = `Bearer ${env.LEAD_WEBHOOK_TOKEN}`;
  const lines = [
    'New DualMind enterprise lead',
    `${lead.name} <${lead.email}>, ${lead.company} (${lead.team_size})`,
    `Use case: ${lead.use_case}`,
    lead.message ? `Message: ${lead.message.slice(0, 500)}` : null,
    `Source: ${[lead.source, lead.ref, lead.utm.campaign].filter(Boolean).join(' / ') || 'direct'}${country ? ` (${country})` : ''}`,
  ].filter(Boolean);
  const response = await fetchImpl(env.LEAD_WEBHOOK_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: lines.join('\n'), content: lines.join('\n') }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`webhook answered ${response.status}`);
  return true;
}

async function siteverify(token, secret, ip) {
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set('remoteip', ip);
  const response = await fetch(TURNSTILE_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(5000) });
  if (!response.ok) return false;
  return (await response.json())?.success === true;
}

async function readBody(request, limit) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Per-client counter in the Cache API (same approach as signup.js; per data centre, not atomic). */
export async function cacheRateLimit(request, url, scope = 'lead') {
  const cache = globalThis.caches?.default;
  const ip = request.headers.get('CF-Connecting-IP');
  if (!cache || !ip) return true;
  const key = new Request(`${url.origin}/__rate-limit/${scope}/${encodeURIComponent(clientKey(ip))}`);
  const hit = await cache.match(key);
  const count = hit ? Number(await hit.text()) || 0 : 0;
  if (count >= RATE_LIMIT.max) return false;
  await cache.put(key, new Response(String(count + 1), { headers: { 'Cache-Control': `max-age=${RATE_LIMIT.windowSeconds}` } }));
  return true;
}

function json(data, status, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}
