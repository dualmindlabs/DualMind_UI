import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { expect, type Page, test } from '@playwright/test';

// Launch screens: the sign-in page (guest flag on, so the "Try it free" link shows) and the
// free-limit pop-up on the landing page (the quota says 0 battles left, so no Cloudflare
// Turnstile is needed). Desktop and phone, dark and light. Also checks Esc and focus return.

const OUT = path.resolve(process.cwd(), 'shots-out');
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900, phone: false },
  { name: 'phone', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['dark', 'light'] as const;

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([
    { name: 'dm_preview', value: '1', url: baseURL ?? 'http://127.0.0.1:8787' },
  ]);
});

async function mockLaunchApi(page: Page, remaining: number) {
  await page.route('**/api/config/public', route =>
    route.fulfill({
      json: {
        guestBattle: true,
        privateArena: false,
        turnstileSiteKey: '1x00000000000000000000AA',
      },
    }),
  );
  await page.route('**/api/arena/quota', route =>
    route.fulfill({
      json: { signedIn: false, guest: { enabled: true, limit: 3, remaining } },
    }),
  );
  // The Turnstile script is not needed for these screens.
  await page.route('https://challenges.cloudflare.com/**', route => route.abort());
}

async function capture(page: Page, name: string, vp: string, theme: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
  await page.mouse.move(0, 0);
  const handle = await page.addStyleTag({
    content: '[data-slot="site-header"] { position: static !important; }',
  });
  await page.screenshot({ path: path.join(OUT, `${name}__${vp}__${theme}.png`), fullPage: true });
  await handle.evaluate(node => (node as Element).remove());
}

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test.describe(`launch ${vp.name} ${theme}`, () => {
      test.use({
        viewport: { width: vp.width, height: vp.height },
        hasTouch: vp.phone,
        isMobile: vp.phone,
        colorScheme: theme,
        reducedMotion: 'reduce',
      });

      test.beforeEach(async ({ page }) => {
        await page.addInitScript(v => window.localStorage.setItem('dm.theme', v), theme);
      });

      test('sign-in page', async ({ page }) => {
        await mockLaunchApi(page, 3);
        await page.goto('/login/');
        await expect(page.getByRole('heading', { level: 1 })).toContainText('Welcome back');
        await expect(page.getByTestId('guest-try-link')).toBeVisible();
        await capture(page, 'login', vp.name, theme);
      });

      test('free-limit pop-up', async ({ page }) => {
        await mockLaunchApi(page, 0);
        await page.goto('/');
        const options = page.getByRole('button', { name: 'See your options' });
        await options.scrollIntoViewIfNeeded();
        await expect(options).toBeVisible();
        await options.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('Free during early access. More plans coming.');
        await expect(dialog.getByRole('link', { name: /See pricing/ })).toHaveAttribute(
          'href',
          'https://dualmindlab.tech/pricing',
        );
        await page.waitForTimeout(600);
        await page.screenshot({
          path: path.join(OUT, `limit-dialog__${vp.name}__${theme}.png`),
        });
        for (let i = 0; i < 8; i += 1) {
          await page.keyboard.press('Tab');
          // Base UI's focus guards hand focus back a tick later, so poll instead of reading once.
          await expect
            .poll(() => dialog.evaluate(node => node.contains(document.activeElement)))
            .toBe(true);
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(options).toBeFocused();
      });
    });
  }
}
