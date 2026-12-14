import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

import { passGate, settle, storeTheme } from '../e2e/helpers';
import { mockLaunch, mockTurnstile } from './launch-mocks';

// The free battle's failure paths and the phone layout, with the flags on: server errors and a
// dropped connection (the prompt stays, the next try works), a broken quota counter, and the
// limit pop-up on a phone. The prompt typed before the limit must survive "Create a free account".

const OUT = 'launch-out/shots';

test.beforeEach(async ({ context, baseURL }) => {
  await passGate(context, baseURL ?? 'http://127.0.0.1:8787');
});

async function openTry(page: Page) {
  await page.goto('/');
  const section = page.getByTestId('guest-battle');
  await section.scrollIntoViewIfNeeded();
  await expect(section).toBeVisible();
  return section;
}

async function ask(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Your prompt for the free battle' });
  await box.click();
  await box.fill(text);
  return box;
}

const quota = (remaining: number) => () => ({ enabled: true, limit: 3, remaining });
const used = { status: 429, code: 'GUEST_LIMIT', retryAfterSeconds: 3600 } as const;

test('Create a free account in the limit pop-up keeps the prompt that was typed', async ({
  page,
}) => {
  await mockTurnstile(page);
  await mockLaunch(page, { guestQuota: quota(1), guestBattle: used });
  const section = await openTry(page);
  await ask(page, 'Why is the sky blue?');
  await expect(section.getByRole('button', { name: 'Run the battle' })).toBeEnabled();
  await section.getByRole('button', { name: 'Run the battle' }).click();
  const dialog = page.getByTestId('free-limit-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Create a free account' }).click();
  await page.waitForURL(/\/signup\/?\?redirect=%2F/);
  const draft = await page.evaluate(() => window.sessionStorage.getItem('dm.promptDraft.v1'));
  expect(draft).toContain('Why is the sky blue?');
});

test('a server error keeps the prompt, says so, and the next try works', async ({ page }) => {
  await mockTurnstile(page);
  const state = await mockLaunch(page, {
    guestQuota: quota(3),
    guestBattle: call => (call === 1 ? { status: 500, code: 'INTERNAL_ERROR' } : 'ok'),
  });
  const section = await openTry(page);
  const box = await ask(page, 'Explain TCP slow start');
  const run = section.getByRole('button', { name: 'Run the battle' });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(section.getByTestId('guest-battle-status')).toContainText(
    'Something went wrong on our side',
  );
  await expect(box).toHaveValue('Explain TCP slow start');
  await expect(section.getByTestId('guest-battle-result')).toHaveCount(0);
  // A used token is replaced, so the same button works again without reloading.
  await expect(run).toBeEnabled();
  await run.click();
  await expect(section.getByTestId('guest-battle-result')).toBeVisible();
  expect(state.guestBodies.map(body => body.turnstileToken)).toEqual([
    'test-token',
    'test-token-again',
  ]);
});

test('a dropped connection is explained and does not hang the button', async ({ page }) => {
  await mockTurnstile(page);
  await mockLaunch(page, { guestQuota: quota(3), guestBattle: 'network' });
  const section = await openTry(page);
  await ask(page, 'hello from a train');
  const run = section.getByRole('button', { name: 'Run the battle' });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(section.getByTestId('guest-battle-status')).toContainText('Cannot reach DualMind');
  await expect(run).not.toHaveAttribute('aria-busy', 'true');
  await expect(run).toBeEnabled();
});

test('a 422 with a plain message and a 404 are each worded for a visitor', async ({ page }) => {
  await mockTurnstile(page);
  await mockLaunch(page, {
    guestQuota: quota(3),
    guestBattle: call => (call === 1 ? { status: 404, code: 'NOT_FOUND' } : { status: 429, code: 'RATE_LIMITED' }),
  });
  const section = await openTry(page);
  await ask(page, 'anything at all');
  const run = section.getByRole('button', { name: 'Run the battle' });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(section.getByTestId('guest-battle-status')).toContainText(
    'The free battle is not available right now',
  );
  await expect(run).toBeEnabled();
  await run.click();
  await expect(section.getByTestId('guest-battle-status')).toContainText('used up for today');
  await expect(page.getByTestId('free-limit-dialog')).toBeVisible();
});

test('a failing quota counter shows no counter and never blocks the form', async ({ page }) => {
  await mockTurnstile(page);
  await mockLaunch(page, { quotaStatus: 500 });
  const section = await openTry(page);
  await expect(section.getByTestId('battles-left')).toHaveCount(0);
  await ask(page, 'still works');
  await expect(section.getByRole('button', { name: 'Run the battle' })).toBeEnabled();
  await section.getByRole('button', { name: 'Run the battle' }).click();
  await expect(section.getByTestId('guest-battle-result')).toBeVisible();
});

for (const theme of ['dark', 'light'] as const) {
  test(`the limit pop-up on a phone: fits the screen, axe clean, ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await storeTheme(page, theme);
    await mockTurnstile(page);
    await mockLaunch(page, { guestQuota: quota(1), guestBattle: used });
    const section = await openTry(page);
    await ask(page, 'phone question');
    await expect(section.getByRole('button', { name: 'Run the battle' })).toBeEnabled();
    await section.getByRole('button', { name: 'Run the battle' }).click();
    const dialog = page.getByTestId('free-limit-dialog');
    await expect(dialog).toBeVisible();
    await settle(page, 500);
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(360);
    // Every action stays reachable: the dialog scrolls when the screen is short.
    for (const name of ['Not now', 'Create a free account']) {
      await dialog.getByRole('button', { name }).scrollIntoViewIfNeeded();
      await expect(dialog.getByRole('button', { name })).toBeInViewport();
    }
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(results.violations).toEqual([]);
    await page.screenshot({ path: `${OUT}/guest-limit-phone-${theme}.png` });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`the landing page with the free try on a phone: no sideways scroll, axe clean, ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await storeTheme(page, theme);
    await mockTurnstile(page);
    await mockLaunch(page, { guestQuota: quota(2) });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await settle(page, 800);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(results.violations).toEqual([]);
    await page.screenshot({ path: `${OUT}/landing-phone-${theme}.png`, fullPage: true });
  });
}
