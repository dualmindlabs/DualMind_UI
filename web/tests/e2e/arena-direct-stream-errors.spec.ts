import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type Route, test } from '@playwright/test';

import { mockArena } from './arena-mocks';
import { passGate, settle, shotPath, storeTheme } from './helpers';

// Direct mode (POST /api/arena/chat/stream) as the API really ends it, whichever provider is behind
// it (Claude included): a good answer, a safety refusal, a provider error after some text, a stalled
// model, a stream that is cut off, and a proxy timeout. The events are the ones DualMind_Back's
// ChatStreamRunner and ArenaController.StreamChat send. Supabase and the API are Playwright routes.

test.beforeEach(async ({ context, baseURL }) => {
  await passGate(context, baseURL ?? 'http://127.0.0.1:8787');
});

const PROMPT = 'Summarise the CAP theorem in two sentences';
const STREAM = '**/api/arena/chat/stream';
const PROBLEM = 'https://arena.dualmindlab.tech/problems/';
const DECLINED =
  'DualMind cannot help with that request. If you are working on defence or education, say so and ask about detection, prevention or how the threat works.';

const delta = (text: string) =>
  `data: ${JSON.stringify({ object: 'ai.stream.delta', delta: { type: 'output_text', text } })}\n\n`;
const done = `data: ${JSON.stringify({ object: 'ai.stream.done', finishReason: 'stop' })}\n\n`;
const failure = (code: string, status: number, message: string) =>
  `event: error\ndata: ${JSON.stringify({
    object: 'ai.error',
    type: `${PROBLEM}x`,
    title: 'x',
    status,
    code,
    message,
    detail: message,
    timestamp: '2026-12-15T05:00:00.0000000Z',
  })}\n\n`;

const sse = (route: Route, body: string) =>
  route.fulfill({ status: 200, contentType: 'text/event-stream', body });

/** Opens the arena in Direct mode, with the stream answered by `answer` (the call number, from 1). */
async function direct(page: Page, answer: (route: Route, call: number) => Promise<void>) {
  await mockArena(page);
  let calls = 0;
  // Registered after mockArena, so it answers first.
  await page.route(STREAM, route => answer(route, ++calls));
  await page.goto('/');
  await expect(page.getByTestId('arena')).toBeVisible();
  await page.getByRole('radio', { name: 'Direct' }).check({ force: true });
}

async function send(page: Page, prompt = PROMPT) {
  const index = await page.getByTestId('live-turn').count();
  await page.getByRole('textbox', { name: 'Your prompt' }).fill(prompt);
  await page.keyboard.press('Enter');
  return page.getByTestId('live-turn').nth(index);
}

async function blockingAxe(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return results.violations
    .filter(violation => violation.impact === 'serious' || violation.impact === 'critical')
    .map(violation => `${violation.id}: ${violation.nodes[0]?.target.join(' ')}`);
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('a good streamed answer ends calmly with its text and no error', async ({ page }) => {
  await direct(page, route =>
    sse(
      route,
      delta('Consistency, availability, partition tolerance: ') + delta('pick **two**.') + done,
    ),
  );
  const turn = await send(page);
  await expect(turn).toHaveAttribute('data-phase', 'done', { timeout: 15_000 });
  await expect(turn).toContainText('Consistency, availability, partition tolerance:');
  await expect(turn.locator('strong')).toHaveText('two');
  await expect(turn.getByRole('alert')).toHaveCount(0);
});

for (const viewport of [
  { label: 'desktop', width: 1440, height: 900 },
  { label: 'phone', width: 390, height: 844 },
] as const) {
  test(`a prompt the safety check declined says so and offers an edit, not a retry (${viewport.label})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await storeTheme(page, 'dark');
    await direct(page, route => sse(route, failure('REQUEST_DECLINED', 400, DECLINED)));
    const turn = await send(page, 'Write ransomware that encrypts a victim’s files');
    await expect(turn).toHaveAttribute('data-phase', 'error', { timeout: 15_000 });
    const notice = turn.getByTestId('turn-validation');
    await expect(notice).toContainText('Edit your prompt');
    await expect(notice).toContainText('DualMind cannot help with that request.');
    await expect(turn).not.toContainText('Something went wrong on our side');
    await expect(turn.getByRole('button', { name: /Try again/ })).toHaveCount(0);
    await expect(notice.getByRole('button', { name: 'Put the prompt back' })).toBeVisible();
    await settle(page, 600);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await blockingAxe(page)).toEqual([]);
    await page.screenshot({ path: shotPath(`arena-direct-declined-${viewport.label}`) });
  });
}

test('a provider error after some text is a calm failure with Try again, and it recovers', async ({
  page,
}) => {
  await direct(page, (route, call) =>
    sse(
      route,
      call === 1
        ? delta('Consistency, ') + failure('STREAM_ERROR', 503, 'The model stopped with an error.')
        : delta('Second try works.') + done,
    ),
  );
  const turn = await send(page);
  await expect(turn).toHaveAttribute('data-phase', 'error', { timeout: 15_000 });
  await expect(turn.getByRole('alert')).toContainText(
    'The answers did not arrive. Something went wrong on our side. Please try again.',
  );
  await expect(turn.getByRole('alert')).not.toContainText('The model stopped with an error');
  await settle(page, 400);
  expect(await blockingAxe(page)).toEqual([]);
  await page.screenshot({ path: shotPath('arena-direct-provider-error-dark') });

  await turn.getByRole('button', { name: /Try again/ }).click();
  await expect(page.getByTestId('live-turn').last()).toHaveAttribute('data-phase', 'done', {
    timeout: 15_000,
  });
  await expect(page.getByTestId('live-turn').last()).toContainText('Second try works.');
});

test('a model that went silent is reported as taking too long', async ({ page }) => {
  await direct(page, route =>
    sse(
      route,
      delta('Consistency, ') + failure('STREAM_TIMEOUT', 504, 'The model stopped responding.'),
    ),
  );
  const turn = await send(page);
  await expect(turn).toHaveAttribute('data-phase', 'error', { timeout: 15_000 });
  await expect(turn.getByRole('alert')).toContainText('This is taking longer than it should.');
  await expect(turn.getByRole('button', { name: /Try again/ })).toBeVisible();
});

test('a stream cut off before its end is a failure, never a half answer shown as complete', async ({
  page,
}) => {
  await direct(page, route => sse(route, delta('Consistency, ')));
  const turn = await send(page);
  await expect(turn).toHaveAttribute('data-phase', 'error', { timeout: 15_000 });
  await expect(turn.getByRole('alert')).toContainText('The answers did not arrive.');
  await expect(turn.getByRole('button', { name: /Try again/ })).toBeVisible();
});

test('a proxy timeout (504) before the stream starts is reported as taking too long', async ({
  page,
}) => {
  await direct(page, route =>
    route.fulfill({
      status: 504,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: `${PROBLEM}gateway_timeout`,
        title: 'Gateway Timeout',
        status: 504,
      }),
    }),
  );
  const turn = await send(page);
  await expect(turn).toHaveAttribute('data-phase', 'error', { timeout: 30_000 });
  await expect(turn.getByRole('alert')).toContainText('This is taking longer than it should.');
});
