import { expect, test } from '@playwright/test';

import { mockArena } from '../e2e/arena-mocks';
import { LIVE, probe, settle } from './audit';

// What the first hard pass never covered: a whole signed-in session (battle, second battle in the
// same thread, vote, reload, sign out) with the real streaming backend of the e2e server and
// Supabase answered by routes. A real account and a real model call need secrets and cost
// credits, so they stay out of CI. Findings are collected and asserted at the end.

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([
    { name: 'dm_preview', value: '1', url: baseURL ?? 'http://127.0.0.1:8787' },
  ]);
});

test.describe('signed-in session', () => {
  test.skip(LIVE, 'needs mocks');
  test.use({ viewport: { width: 1440, height: 900 } });

  test('battle, second battle, vote, reload, sign out', async ({ page }) => {
    const found = probe(page);
    const findings: string[] = [];
    await mockArena(page);
    await page.goto('/?arena=new');
    await expect(page.getByTestId('arena')).toBeVisible();

    const prompt = page.getByRole('textbox', { name: 'Your prompt' });
    for (const text of ['First question for the session', 'Second question, same thread']) {
      await prompt.click();
      await prompt.fill(text);
      await page.keyboard.press('Enter');
      const turn = page.getByTestId('live-turn').last();
      await expect(turn).toHaveAttribute('data-phase', 'awaiting_vote', { timeout: 20_000 });
      await turn.getByRole('button', { name: /B is better/ }).click();
      await expect(turn).toHaveAttribute('data-phase', 'revealed');
    }
    await settle(page, 600);
    const turns = await page.getByTestId('live-turn').count();
    if (turns < 2) findings.push(`expected 2 turns in the thread, saw ${turns}`);
    await page.screenshot({ path: 'hardtest-out/shots/session-1-two-turns.png' });

    await page.reload();
    await expect(page.getByTestId('arena')).toBeVisible();
    await settle(page, 800);
    await page.screenshot({ path: 'hardtest-out/shots/session-2-after-reload.png' });
    const stillSignedIn = await page
      .getByRole('button', { name: /account|ada/i })
      .first()
      .isVisible()
      .catch(() => false);
    if (!stillSignedIn) findings.push('after a reload no account menu is visible');

    await page
      .getByRole('button', { name: /account|ada/i })
      .first()
      .click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await settle(page, 1000);
    await page.screenshot({ path: 'hardtest-out/shots/session-3-signed-out.png' });
    const stored = await page.evaluate(() =>
      Object.keys(window.localStorage).filter(key => key.startsWith('sb-')),
    );
    if (stored.length > 0) findings.push(`session keys left after sign out: ${stored.join(', ')}`);

    findings.push(...found.errors.filter(e => !/Failed to load resource/.test(e)));
    expect.soft(findings, 'signed-in session').toEqual([]);
  });
});
