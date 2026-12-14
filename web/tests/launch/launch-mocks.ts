import type { Page, Route } from '@playwright/test';

// The launch features for the flags-on pass: the backend's public config, the quota counter, the
// guest battle (with a stand-in for the Cloudflare Turnstile script) and the private arena, all
// answered from memory. Nothing here reaches a real server, a real model or a real captcha.
// Routes added later win in Playwright, so call these after mockArena() when a test is signed in.

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers,
    body: JSON.stringify(body),
  });

export const ANSWER_LEFT =
  'A **binary search** halves the range each step, so a sorted list of a million items needs about twenty looks.';
export const ANSWER_RIGHT =
  'Binary search compares the middle item with the target and drops the half that cannot contain it.';

export interface QuotaPart {
  enabled: boolean;
  limit: number;
  remaining: number;
}

export type GuestMode =
  'ok' | 'network' | { status: number; code: string; retryAfterSeconds?: number };

export interface LaunchOptions {
  /** The backend's flags and site key for `GET /api/config/public`. */
  config?: { guestBattle: boolean; privateArena: boolean; turnstileSiteKey: string | null };
  /** `GET /api/arena/quota`: the guest and private counters (a function: it changes per call). */
  guestQuota?: () => QuotaPart;
  privateQuota?: () => QuotaPart;
  /** How `POST /api/arena/guest-battle` answers. */
  guestBattle?: GuestMode | ((call: number) => GuestMode);
  /** `GET /api/arena/quota` answers this status instead of the counters (the counter is only a display aid). */
  quotaStatus?: number;
  /** `private-arenas/{id}/battle` answers 429 once this many battles have run. */
  privateBattleLimit?: number;
  /** Which arenas exist at the start. */
  arenas?: Array<{ id: string; name: string; promptCount: number; battlesDone: number }>;
}

export interface LaunchState {
  requests: string[];
  guestBodies: Array<Record<string, unknown>>;
  votes: Array<Record<string, unknown>>;
  arenas: Array<{ id: string; name: string; promptCount: number; battlesDone: number }>;
}

/** A stand-in for api.js: render() hands back a token a moment later, like a passed check. */
const TURNSTILE_STUB = `
window.turnstile = {
  render(el, opts) {
    el.setAttribute('data-stub', 'turnstile');
    el.textContent = 'Check passed (test stand-in)';
    window.__turnstileCallback = opts.callback;
    setTimeout(() => opts.callback('test-token'), 30);
    return 'w1';
  },
  reset() {
    // Like the real widget: a fresh token a moment after a reset.
    setTimeout(() => window.__turnstileCallback && window.__turnstileCallback('test-token-again'), 30);
  },
  remove() {}
};`;

export async function mockTurnstile(page: Page, mode: 'ok' | 'blocked' = 'ok') {
  await page.route('https://challenges.cloudflare.com/**', route =>
    mode === 'blocked'
      ? route.abort('failed')
      : route.fulfill({ status: 200, contentType: 'text/javascript', body: TURNSTILE_STUB }),
  );
}

export async function mockLaunch(page: Page, options: LaunchOptions = {}): Promise<LaunchState> {
  const state: LaunchState = {
    requests: [],
    guestBodies: [],
    votes: [],
    arenas: (options.arenas ?? []).map(arena => ({ ...arena })),
  };
  const config = options.config ?? {
    guestBattle: true,
    privateArena: true,
    turnstileSiteKey: '1x00000000000000000000AA',
  };
  let privateBattles = 0;
  let guestCalls = 0;
  let nextId = 1;

  await page.route('**/api/config/public', route => json(route, 200, config));
  await page.route('**/api/arena/quota', route =>
    options.quotaStatus
      ? json(route, options.quotaStatus, { code: 'INTERNAL_ERROR', message: 'Boom' })
      : json(route, 200, {
          signedIn: false,
          ...(options.guestQuota ? { guest: options.guestQuota() } : {}),
          ...(options.privateQuota ? { privateArena: options.privateQuota() } : {}),
        }),
  );
  await page.route('**/api/arena/guest-battle', async route => {
    state.requests.push('POST /api/arena/guest-battle');
    state.guestBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    guestCalls += 1;
    const chosen = options.guestBattle ?? 'ok';
    const mode = typeof chosen === 'function' ? chosen(guestCalls) : chosen;
    if (mode === 'network') return route.abort('failed');
    if (mode === 'ok') {
      return json(route, 200, {
        agent1: { text: ANSWER_LEFT, model: 'secret/model-one' },
        agent2: { text: ANSWER_RIGHT, model: 'secret/model-two' },
      });
    }
    return json(
      route,
      mode.status,
      {
        type: 'about:blank',
        title: mode.code,
        status: mode.status,
        code: mode.code,
        message: mode.code,
      },
      mode.retryAfterSeconds ? { 'retry-after': String(mode.retryAfterSeconds) } : {},
    );
  });

  await page.route('**/api/private-arenas**', async route => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    state.requests.push(`${method} ${path}`);
    const parts = path.split('/').filter(Boolean); // api, private-arenas, id?, action?
    const id = parts[2];
    const action = parts[3];

    if (!id) {
      if (method === 'GET') return json(route, 200, { items: state.arenas });
      const body = request.postDataJSON() as { name: string; prompts: string[] };
      const created = {
        id: `arena-${nextId++}`,
        name: body.name,
        promptCount: body.prompts.length,
        battlesDone: 0,
      };
      state.arenas.push(created);
      return json(route, 201, { id: created.id });
    }
    const arena = state.arenas.find(item => item.id === id);
    if (!arena) return json(route, 404, { code: 'NOT_FOUND', message: 'Not found' });
    if (method === 'DELETE') {
      state.arenas = state.arenas.filter(item => item.id !== id);
      return json(route, 200, { success: true });
    }
    if (action === 'battle') {
      privateBattles += 1;
      if (options.privateBattleLimit !== undefined && privateBattles > options.privateBattleLimit) {
        return json(
          route,
          429,
          {
            type: 'about:blank',
            title: 'RATE_LIMITED',
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Limit',
          },
          { 'retry-after': '7200' },
        );
      }
      return json(route, 200, {
        battleId: `pb-${privateBattles}`,
        agent1: { text: ANSWER_LEFT },
        agent2: { text: ANSWER_RIGHT },
      });
    }
    if (action === 'vote') {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.votes.push(body);
      arena.battlesDone += 1;
      return json(route, 200, {
        models: {
          left: { name: 'llama-3.3-70b', displayName: 'Llama 3.3 70B' },
          right: { name: 'gpt-oss-120b', displayName: 'GPT OSS 120B' },
        },
      });
    }
    if (action === 'board') {
      return json(route, 200, {
        items: state.votes.length
          ? [
              {
                model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
                wins: 1,
                losses: 0,
                ties: 0,
                battles: 1,
              },
              { model: 'groq/compound-mini', wins: 0, losses: 1, ties: 0, battles: 1 },
            ]
          : [],
      });
    }
    return json(route, 200, arena);
  });

  return state;
}
