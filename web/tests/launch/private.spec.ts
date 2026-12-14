import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

import { mockArena } from '../e2e/arena-mocks';
import { passGate, settle, storeTheme } from '../e2e/helpers';
import { mockLaunch } from './launch-mocks';

// The private arena (/private/) with its flags on: sign-in gate, create, run blind battles on your
// own prompts, vote, the reveal, your board, the limit pop-up, the 3-arena cap and delete.

const OUT = 'launch-out/shots';

test.beforeEach(async ({ context, baseURL }) => {
  await passGate(context, baseURL ?? 'http://127.0.0.1:8787');
});

const quota = (remaining: number) => () => ({ enabled: true, limit: 5, remaining });

async function signedIn(page: Page, options: Parameters<typeof mockLaunch>[1] = {}) {
  await mockArena(page);
  return mockLaunch(page, options);
}

test('says the feature is not open yet while the backend flag is off', async ({ page }) => {
  await signedIn(page, {
    config: { guestBattle: false, privateArena: false, turnstileSiteKey: null },
  });
  await page.goto('/private/');
  await expect(page.getByTestId('private-notice')).toContainText('Private arenas are not open yet');
});

test('a signed-out visitor is sent to sign in and back here', async ({ page }) => {
  await mockLaunch(page);
  await page.goto('/private/');
  await page.waitForURL(/\/login\/?\?/);
  expect(decodeURIComponent(new URL(page.url()).search)).toContain('/private/');
});

test('create validates, then runs a blind battle, reveals on vote and builds the board', async ({
  page,
}) => {
  const state = await signedIn(page, { privateQuota: quota(5) });
  await page.goto('/private/');
  await expect(page.getByTestId('private-empty')).toBeVisible();
  await expect(page.getByTestId('private-pro')).toContainText('coming soon');
  await page.screenshot({ path: `${OUT}/private-1-empty.png` });

  const form = page.getByTestId('private-create');
  await form.getByRole('button', { name: 'Create arena' }).click();
  await expect(form.locator('[data-slot="field-error"]').first()).toContainText(
    'Give the arena a name.',
  );
  await expect(form.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true');
  expect(state.arenas).toHaveLength(0);
  await page.screenshot({ path: `${OUT}/private-2-validation.png` });

  await form.getByLabel('Name').fill('Support replies');
  await form
    .getByLabel('Prompts')
    .fill('How do I reset my password?\nWhere is my invoice?\nCancel my plan');
  await form.getByRole('button', { name: 'Create arena' }).click();
  const runner = page.getByTestId('private-runner');
  await expect(runner).toBeVisible();
  await expect(page.getByTestId('private-progress')).toContainText('0 of 3 prompts judged');

  await runner.getByRole('button', { name: 'Run the first battle' }).click();
  await expect(runner.getByLabel('Answer A')).toBeVisible();
  await expect(runner.getByLabel('Answer B')).toBeVisible();
  // Blind: no model names before the vote.
  await expect(runner).not.toContainText('Llama 3.3 70B');
  await page.screenshot({ path: `${OUT}/private-3-voting.png` });

  await runner.getByRole('button', { name: 'A is better' }).click();
  await expect(runner.getByLabel('Answer A')).toContainText('Llama 3.3 70B');
  await expect(runner.getByLabel('Answer B')).toContainText('GPT OSS 120B');
  expect(state.votes).toEqual([{ battleId: 'pb-1', choice: 'left' }]);
  await expect(page.getByTestId('private-progress')).toContainText('1 of 3 prompts judged');
  await expect(page.getByTestId('private-board')).toContainText(/llama/i);
  await expect(page.getByTestId('private-board')).toContainText(/compound/i);
  await settle(page, 400);
  await page.screenshot({ path: `${OUT}/private-4-revealed.png` });

  await expect(runner.getByRole('button', { name: 'Next prompt' })).toBeVisible();
  await expect(runner.getByTestId('battles-left')).toContainText('of 5 private battles left');
});

test('the limit: a 429 on the battle opens the pop-up with a retry hint', async ({ page }) => {
  await signedIn(page, {
    privateQuota: quota(0),
    privateBattleLimit: 0,
    arenas: [{ id: 'a1', name: 'Support replies', promptCount: 3, battlesDone: 0 }],
  });
  await page.goto('/private/');
  const runner = page.getByTestId('private-runner');
  await expect(runner.getByTestId('battles-left')).toContainText('0 of 5 private battles left');
  await runner.getByRole('button', { name: 'Run the first battle' }).click();
  const dialog = page.getByTestId('free-limit-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('private battles');
  await expect(dialog).toContainText('in about 2 hours');
  await expect(dialog.getByRole('button', { name: 'Create a free account' })).toHaveCount(0);
  await page.screenshot({ path: `${OUT}/private-5-limit.png` });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(runner.getByRole('alert')).toBeVisible();
  await expect(runner.getByRole('button', { name: 'See your options' })).toBeVisible();
});

test('three arenas is the cap: the form turns off and says why; delete asks first', async ({
  page,
}) => {
  const state = await signedIn(page, {
    arenas: [
      { id: 'a1', name: 'One', promptCount: 2, battlesDone: 2 },
      { id: 'a2', name: 'Two', promptCount: 4, battlesDone: 0 },
      { id: 'a3', name: 'Three', promptCount: 5, battlesDone: 1 },
    ],
  });
  await page.goto('/private/');
  await expect(page.getByRole('tablist', { name: 'Your private arenas' })).toBeVisible();
  await expect(page.getByTestId('private-create')).toContainText('You have 3 private arenas');
  await expect(
    page.getByTestId('private-create').getByRole('button', { name: 'Create arena' }),
  ).toBeDisabled();
  // A finished arena says so and cannot start another battle.
  await expect(page.getByTestId('private-runner')).toContainText('Every prompt has been judged');

  await page.getByRole('tab', { name: 'Two' }).click();
  await page.getByRole('button', { name: 'Delete arena' }).click();
  expect(state.arenas).toHaveLength(3);
  await page.screenshot({ path: `${OUT}/private-6-delete-confirm.png` });
  await page.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByRole('button', { name: 'Delete arena' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete arena' }).click();
  await page.getByRole('button', { name: 'Delete this arena' }).click();
  await expect(page.getByRole('tab', { name: 'Two' })).toHaveCount(0);
  expect(state.arenas.map(arena => arena.id)).toEqual(['a1', 'a3']);
  await expect(
    page.getByTestId('private-create').getByRole('button', { name: 'Create arena' }),
  ).toBeEnabled();
});

for (const theme of ['dark', 'light'] as const) {
  for (const size of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ]) {
    test(`axe and overflow: ${theme} ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await storeTheme(page, theme);
      await signedIn(page, {
        privateQuota: quota(4),
        arenas: [{ id: 'a1', name: 'Support replies', promptCount: 3, battlesDone: 0 }],
      });
      await page.goto('/private/');
      const runner = page.getByTestId('private-runner');
      await runner.getByRole('button', { name: 'Run the first battle' }).click();
      await expect(runner.getByLabel('Answer A')).toBeVisible();
      await runner.getByRole('button', { name: 'Tie' }).click();
      await expect(runner.getByLabel('Answer A')).toContainText('Llama 3.3 70B');
      await settle(page, 500);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(results.violations).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({
        path: `${OUT}/private-${theme}-${size.name}.png`,
        fullPage: true,
      });
    });
  }
}
