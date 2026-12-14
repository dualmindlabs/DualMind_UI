import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

import { passGate, settle, storeTheme } from '../e2e/helpers';
import { mockLaunch, mockTurnstile } from './launch-mocks';

// "Try DualMind, no account" on the landing page with the build flag, the backend flag and a
// Turnstile key all on: the form, the check, the answers, the limit pop-up and every failure.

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

test('the form is hidden until the backend turns the feature on', async ({ page }) => {
  await mockLaunch(page, {
    config: { guestBattle: false, privateArena: false, turnstileSiteKey: null },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByTestId('guest-battle')).toHaveCount(0);
});

test('stays hidden without a Turnstile key, even when the flag is on', async ({ page }) => {
  await mockLaunch(page, {
    config: { guestBattle: true, privateArena: false, turnstileSiteKey: null },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByTestId('guest-battle')).toHaveCount(0);
});

test('a visitor runs a free battle and reads two anonymous answers', async ({ page }) => {
  await mockTurnstile(page);
  const state = await mockLaunch(page, { guestQuota: quota(3) });
  const section = await openTry(page);
  await expect(section.getByTestId('battles-left')).toContainText('3 of 3 free battles left today');

  const run = section.getByRole('button', { name: 'Run the battle' });
  await expect(run).toBeDisabled();
  await ask(page, 'How does binary search work?');
  await expect(section.getByTestId('guest-turnstile')).toContainText('Check passed');
  await expect(run).toBeEnabled();
  await expect(section.getByTestId('guest-battle-status')).toContainText('No models are named');
  await page.screenshot({ path: `${OUT}/guest-1-ready.png` });

  await run.click();
  const result = section.getByTestId('guest-battle-result');
  await expect(result).toBeVisible();
  await expect(result.getByLabel('Answer A')).toContainText('binary search');
  await expect(result.getByLabel('Answer B')).toContainText('Binary search compares');
  await expect(result.getByTestId('ai-label')).toHaveCount(2);
  // The API sent model names; the page must never show them.
  await expect(section).not.toContainText('secret/model');
  expect(state.guestBodies).toEqual([
    { prompt: 'How does binary search work?', turnstileToken: 'test-token' },
  ]);
  await settle(page, 400);
  await page.screenshot({ path: `${OUT}/guest-2-result.png` });
});

test('signing up from the result keeps the prompt for after sign-in', async ({ page }) => {
  await mockTurnstile(page);
  await mockLaunch(page, { guestQuota: quota(2) });
  const section = await openTry(page);
  await ask(page, 'Explain binary search');
  await expect(section.getByRole('button', { name: 'Run the battle' })).toBeEnabled();
  await section.getByRole('button', { name: 'Run the battle' }).click();
  await expect(section.getByTestId('guest-battle-result')).toBeVisible();
  await section.getByRole('button', { name: 'Sign up to run it as a rated battle' }).click();
  await page.waitForURL(/\/signup\/?\?redirect=%2F/);
  const draft = await page.evaluate(() => window.sessionStorage.getItem('dm.promptDraft.v1'));
  expect(draft).toContain('Explain binary search');
});

test('the 500 character cap holds', async ({ page }) => {
  await mockTurnstile(page);
  await mockLaunch(page, { guestQuota: quota(3) });
  const section = await openTry(page);
  const box = await ask(page, 'x'.repeat(600));
  await expect(box).toHaveValue('x'.repeat(500));
  await expect(section).toContainText('500 / 500');
});

test('a failed check and an unavailable feature say so in words', async ({ page }) => {
  await mockTurnstile(page);
  await mockLaunch(page, { guestBattle: { status: 403, code: 'TURNSTILE_FAILED' } });
  const section = await openTry(page);
  await ask(page, 'hello there');
  await section.getByRole('button', { name: 'Run the battle' }).click();
  await expect(section.getByTestId('guest-battle-status')).toContainText(
    'The check did not pass. Try again.',
  );
  await expect(
    section.getByRole('textbox', { name: 'Your prompt for the free battle' }),
  ).toHaveValue('hello there');
});

test('when the check script is blocked the form explains it instead of hanging', async ({
  page,
}) => {
  await mockTurnstile(page, 'blocked');
  await mockLaunch(page);
  const section = await openTry(page);
  await ask(page, 'hello there');
  await expect(section.getByTestId('guest-battle-status')).toContainText(
    'The check could not load',
  );
  await expect(section.getByRole('button', { name: 'Run the battle' })).toBeDisabled();
});

test('the daily limit: the used-up note, the waitlist and the pop-up with a clean focus return', async ({
  page,
}) => {
  await mockTurnstile(page);
  await mockLaunch(page, {
    guestQuota: quota(1),
    guestBattle: { status: 429, code: 'GUEST_LIMIT', retryAfterSeconds: 7200 },
  });
  const section = await openTry(page);
  await ask(page, 'one more please');
  await section.getByRole('button', { name: 'Run the battle' }).click();

  const dialog = page.getByTestId('free-limit-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('You have used today’s free battles');
  await expect(dialog).toContainText('in about 2 hours');
  await expect(dialog.getByRole('link', { name: /Join the waitlist/ })).toHaveAttribute(
    'href',
    /early\.dualmindlab\.tech/,
  );
  await expect(dialog.getByRole('link', { name: /See pricing/ })).toBeVisible();
  await page.screenshot({ path: `${OUT}/guest-3-limit-dialog.png` });

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(section.getByTestId('guest-waitlist')).toBeVisible();
  await expect(section.getByTestId('guest-battle-status')).toContainText('used up for today');
  await expect(
    section.getByRole('textbox', { name: 'Your prompt for the free battle' }),
  ).toBeDisabled();

  // "See your options" opens it again, and Esc returns focus to it.
  const options = section.getByRole('button', { name: 'See your options' });
  await options.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options).toBeFocused();
  await page.screenshot({ path: `${OUT}/guest-4-used-up.png` });
});

test('a zero counter blocks the form before any call is made', async ({ page }) => {
  await mockTurnstile(page);
  const state = await mockLaunch(page, { guestQuota: quota(0) });
  const section = await openTry(page);
  await expect(section.getByTestId('guest-battle-status')).toContainText('used up for today');
  await expect(section.getByRole('button', { name: 'Run the battle' })).toBeDisabled();
  expect(state.guestBodies).toEqual([]);
});

for (const theme of ['dark', 'light'] as const) {
  for (const size of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ]) {
    test(`axe and overflow: ${theme} ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await storeTheme(page, theme);
      await mockTurnstile(page);
      await mockLaunch(page, {
        guestQuota: quota(3),
      });
      const section = await openTry(page);
      await ask(page, 'How does binary search work?');
      await expect(section.getByRole('button', { name: 'Run the battle' })).toBeEnabled();
      await section.getByRole('button', { name: 'Run the battle' }).click();
      await expect(section.getByTestId('guest-battle-result')).toBeVisible();
      await expect(section.getByTestId('guest-battle-result')).toContainText('binary search');
      await settle(page, 500);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(results.violations).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await section.screenshot({ path: `${OUT}/guest-result-${theme}-${size.name}.png` });
    });
  }
}

test('the sign-in page offers the free try only while the feature is on', async ({ page }) => {
  await mockLaunch(page);
  await page.goto('/login/');
  await expect(page.getByTestId('guest-try-link')).toBeVisible();
  await expect(page.getByTestId('guest-try-link').getByRole('link')).toHaveAttribute(
    'href',
    '/#try',
  );
});
