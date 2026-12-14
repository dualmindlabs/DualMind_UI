import type { Page, Route } from '@playwright/test';

// A small stand-in for the Supabase auth server (the build uses the dummy project
// https://e2eproject.supabase.co), for the flags-on sign-in specs: the code send and check,
// the password grant and the profile sync, with failures picked per test.

export const SUPABASE = 'https://e2eproject.supabase.co';
export const GOOD_CODE = '123456';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
};

function jwt(payload: object): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.c2lnbmF0dXJl`;
}

const USER = {
  id: '00000000-0000-4000-8000-000000000002',
  aud: 'authenticated',
  role: 'authenticated',
  email: '',
  phone: '919876543210',
  phone_confirmed_at: '2026-10-01T10:00:00Z',
  app_metadata: { provider: 'phone', providers: ['phone'] },
  user_metadata: {},
  identities: [],
  created_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z',
};

function sessionBody() {
  const now = Math.floor(Date.now() / 1000);
  return {
    access_token: jwt({
      sub: USER.id,
      aud: 'authenticated',
      role: 'authenticated',
      iat: now,
      exp: now + 3600,
      session_id: 'session-launch',
    }),
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: now + 3600,
    refresh_token: 'refresh-launch',
    user: USER,
  };
}

export type Failure = { status: number; code: string; msg?: string } | 'network';

export interface AuthOptions {
  /** How `POST /auth/v1/otp` (send a code) answers; default: sent. */
  otp?: Failure;
  /** How `POST /auth/v1/verify` answers for a wrong code; default: otp_expired. */
  wrongCode?: Failure;
  /** How the password grant answers; default: signed in. */
  password?: Failure;
}

export interface AuthState {
  otpBodies: Array<Record<string, unknown>>;
  verifyBodies: Array<Record<string, unknown>>;
  tokenCalls: number;
}

export async function mockAuth(page: Page, options: AuthOptions = {}): Promise<AuthState> {
  const state: AuthState = { otpBodies: [], verifyBodies: [], tokenCalls: 0 };
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({
      status,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const fail = (route: Route, failure: Failure) =>
    failure === 'network'
      ? route.abort('failed')
      : json(route, failure.status, {
          code: failure.status,
          error_code: failure.code,
          msg: failure.msg ?? failure.code,
        });

  await page.route(`${SUPABASE}/**`, async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          ...CORS,
          'access-control-allow-headers':
            request.headers()['access-control-request-headers'] ?? 'content-type',
          'access-control-max-age': '600',
        },
      });
    }
    const url = new URL(request.url());
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
    switch (url.pathname) {
      case '/auth/v1/otp':
        state.otpBodies.push(body);
        return options.otp ? fail(route, options.otp) : json(route, 200, {});
      case '/auth/v1/verify':
        state.verifyBodies.push(body);
        if (body.token !== GOOD_CODE) {
          return fail(route, options.wrongCode ?? { status: 403, code: 'otp_expired' });
        }
        return json(route, 200, sessionBody());
      case '/auth/v1/token':
        state.tokenCalls += 1;
        return options.password ? fail(route, options.password) : json(route, 200, sessionBody());
      case '/auth/v1/user':
        return json(route, 200, USER);
      case '/auth/v1/logout':
        return route.fulfill({ status: 204, headers: CORS });
      default:
        return json(route, 404, { msg: `unmocked ${url.pathname}` });
    }
  });
  await page.route('**/api/users/sync', route =>
    json(route, 200, { success: true, user: { user_id: USER.id, role: 'user' } }),
  );
  await page.route('**/functions/v1/email-wel-safe', route => json(route, 200, { success: true }));
  return state;
}
