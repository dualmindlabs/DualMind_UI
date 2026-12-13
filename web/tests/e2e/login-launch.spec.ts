import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { passGate, storeTheme } from './helpers';

// The sign-in page's launch polish on the composed site: the value points, privacy and terms
// links, the offline notice, and no accessibility violations in either theme.

test.beforeEach(async ({ context, baseURL }) => {
  await passGate(context, baseURL ?? 'http://127.0.0.1:8787');
});

test('shows what an account gets and the legal links', async ({ page }) => {
  await page.goto('/login/');
  await expect(page.getByRole('list', { name: 'What you get' }).first()).toBeAttached();
  await expect(page.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy/');
  await expect(page.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms/');
  // No free-try link on a build with the guest flag off.
  await expect(page.getByTestId('guest-try-link')).toHaveCount(0);
});

test('on a phone the points sit in the card, and the page does not scroll sideways', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login/');
  await expect(page.getByRole('list', { name: 'What you get' }).first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('says so when the browser goes offline, and clears when it is back', async ({
  page,
  context,
}) => {
  await page.goto('/login/');
  await expect(page.getByTestId('offline-notice')).toBeEmpty();
  await context.setOffline(true);
  await expect(page.getByTestId('offline-notice')).toContainText('You are offline');
  await expect(page.getByRole('button', { name: /Continue with Google/ })).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByTestId('offline-notice')).toBeEmpty();
});

for (const theme of ['dark', 'light'] as const) {
  test(`has no axe violations (${theme})`, async ({ page }) => {
    await storeTheme(page, theme);
    await page.goto('/login/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
