import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect, type Page, test } from '@playwright/test';

import { mockArena } from '../e2e/arena-mocks';

// UI bug sweep: every page, plus the arena in each mode and state, at desktop 1440 and phone 360,
// light and dark. Each capture also runs automatic checks (horizontal overflow, clipped or tiny
// text, broken images, unnamed controls, console errors, failed requests, stuck loaders) and
// appends findings to shots-out/sweep-report.json; the screenshots are reviewed by eye.

const OUT = path.resolve(process.cwd(), 'shots-out');
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900, phone: false },
  { name: 'phone', width: 360, height: 740, phone: true },
] as const;
const THEMES = ['dark', 'light'] as const;

const PAGES = [
  ['landing', '/'],
  ['leaderboard', '/leaderboard/'],
  ['models', '/models/'],
  ['how-it-works', '/how-it-works/'],
  ['about', '/about/'],
  ['faq', '/faq/'],
  ['pricing', '/pricing/'],
  ['credits', '/credits/'],
  ['methodology', '/methodology/'],
  ['data', '/data/'],
  ['developers', '/developers/'],
  ['privacy', '/privacy/'],
  ['terms', '/terms/'],
  ['cookies', '/cookies/'],
  ['login', '/login/'],
  ['signup', '/signup/'],
  ['forgot-password', '/forgot-password/'],
  ['share-missing', '/share/does-not-exist'],
  ['not-found', '/no-such-page/'],
] as const;

interface Finding {
  shot: string;
  kind: string;
  detail: string;
}
const findings: Finding[] = [];

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([
    { name: 'dm_preview', value: '1', url: baseURL ?? 'http://127.0.0.1:8787' },
  ]);
});

test.afterAll(() => {
  writeFileSync(path.join(OUT, 'sweep-report.json'), JSON.stringify(findings, null, 2));
});

function watch(page: Page, shot: string) {
  page.on('console', msg => {
    if (msg.type() === 'error') findings.push({ shot, kind: 'console', detail: msg.text() });
  });
  page.on('pageerror', error => findings.push({ shot, kind: 'pageerror', detail: error.message }));
  page.on('response', res => {
    if (res.status() >= 400 && new URL(res.url()).origin.includes('127.0.0.1')) {
      findings.push({ shot, kind: 'http', detail: `${res.status()} ${res.url()}` });
    }
  });
}

async function audit(page: Page, shot: string) {
  const issues = await page.evaluate(() => {
    const out: Array<{ kind: string; detail: string }> = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) {
      out.push({
        kind: 'overflow-x',
        detail: `scrollWidth ${doc.scrollWidth} > ${doc.clientWidth}`,
      });
    }
    const label = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(el.className).slice(0, 60)} "${(el.textContent ?? '').trim().slice(0, 40)}"`;
    for (const img of Array.from(document.images)) {
      if (img.complete && img.naturalWidth === 0 && img.src) {
        out.push({ kind: 'broken-image', detail: img.src });
      }
    }
    for (const el of Array.from(document.querySelectorAll('button, a, [role="button"]'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const name =
        (el.textContent ?? '').trim() ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.querySelector('img[alt]:not([alt=""])');
      if (!name) out.push({ kind: 'unnamed-control', detail: label(el) });
      if (el.tagName === 'A' && !el.getAttribute('href')) {
        out.push({ kind: 'link-without-href', detail: label(el) });
      }
      if (el.tagName === 'A' && el.getAttribute('href') === '#') {
        out.push({ kind: 'dead-link', detail: label(el) });
      }
    }
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const own = Array.from(el.childNodes).some(
        n => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0,
      );
      if (!own) continue;
      if (parseFloat(style.fontSize) < 11) {
        out.push({ kind: 'tiny-text', detail: `${style.fontSize} ${label(el)}` });
      }
      if (rect.right > window.innerWidth + 1 && style.position !== 'fixed') {
        // A scroller or a hidden off-screen element is fine; flag the rest.
        let scroller = false;
        for (let p: Element | null = el.parentElement; p; p = p.parentElement) {
          const o = getComputedStyle(p).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') scroller = true;
        }
        if (!scroller) out.push({ kind: 'off-screen-right', detail: label(el) });
      }
      if (
        el.scrollWidth > el.clientWidth + 2 &&
        (style.overflowX === 'hidden' || style.overflowX === 'clip') &&
        style.textOverflow !== 'ellipsis'
      ) {
        out.push({ kind: 'clipped-text', detail: label(el) });
      }
    }
    for (const el of Array.from(
      document.querySelectorAll('[aria-busy="true"], [role="progressbar"]'),
    )) {
      out.push({ kind: 'still-loading', detail: label(el) });
    }
    return out.slice(0, 40);
  });
  for (const issue of issues) findings.push({ shot, ...issue });
}

async function shoot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  await audit(page, name);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 0);
  const handle = await page.addStyleTag({
    content: '[data-slot="site-header"] { position: static !important; }',
  });
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
  await handle.evaluate(node => (node as Element).remove());
}

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test.describe(`sweep ${vp.name} ${theme}`, () => {
      test.use({
        viewport: { width: vp.width, height: vp.height },
        hasTouch: vp.phone,
        isMobile: vp.phone,
        colorScheme: theme,
      });

      for (const [slug, url] of PAGES) {
        test(`signed out ${slug}`, async ({ page }) => {
          const name = `page-${slug}__${vp.name}__${theme}`;
          watch(page, name);
          await page.addInitScript(v => window.localStorage.setItem('dm.theme', v), theme);
          await page.route('**/api/**', route =>
            route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
          );
          await page.goto(url);
          await shoot(page, name);
        });
      }

      const modes = ['Battle', 'Side by side', 'Direct'] as const;
      for (const mode of modes) {
        const slug = mode.toLowerCase().replace(/ /g, '-');
        test(`arena ${slug} empty`, async ({ page }) => {
          const name = `arena-${slug}-empty__${vp.name}__${theme}`;
          watch(page, name);
          await page.addInitScript(v => window.localStorage.setItem('dm.theme', v), theme);
          await mockArena(page);
          await page.goto('/?arena=new');
          await expect(page.getByTestId('arena')).toBeVisible();
          const tab = page
            .getByRole('radio', { name: mode })
            .or(page.getByRole('tab', { name: mode }));
          if (
            await tab
              .first()
              .isVisible()
              .catch(() => false)
          )
            await tab.first().click();
          await shoot(page, name);
        });

        test(`arena ${slug} slow, then failed`, async ({ page }) => {
          const name = `arena-${slug}-slow__${vp.name}__${theme}`;
          watch(page, name);
          await page.addInitScript(v => window.localStorage.setItem('dm.theme', v), theme);
          await mockArena(page, { battleDelayMs: 20_000 });
          await page.goto('/?arena=new');
          await expect(page.getByTestId('arena')).toBeVisible();
          const tab = page
            .getByRole('radio', { name: mode })
            .or(page.getByRole('tab', { name: mode }));
          if (
            await tab
              .first()
              .isVisible()
              .catch(() => false)
          )
            await tab.first().click();
          const prompt = page.getByRole('textbox', { name: 'Your prompt' });
          await prompt.fill('hello');
          await page.keyboard.press('Enter');
          await page.waitForTimeout(1500);
          await shoot(page, `${name.replace('-slow', '-waiting')}`);
          if (mode !== 'Direct') {
            await expect(page.getByTestId('matchmaking-slow')).toBeVisible({ timeout: 25_000 });
            await shoot(page, name);
          }
        });
      }

      test('arena signed-in with history', async ({ page }) => {
        const name = `arena-history__${vp.name}__${theme}`;
        watch(page, name);
        await page.addInitScript(v => window.localStorage.setItem('dm.theme', v), theme);
        await mockArena(page);
        await page.goto('/?arena=new');
        await expect(page.getByTestId('arena')).toBeVisible();
        await page.keyboard.press('[');
        await shoot(page, name);
      });

      test('arena history unreachable', async ({ page }) => {
        const name = `arena-history-failed__${vp.name}__${theme}`;
        watch(page, name);
        await page.addInitScript(v => window.localStorage.setItem('dm.theme', v), theme);
        await mockArena(page, { failThreads: true });
        await page.goto('/?arena=new');
        await expect(page.getByTestId('arena')).toBeVisible();
        await page.keyboard.press('[');
        await shoot(page, name);
      });

      test('settings', async ({ page }) => {
        const name = `settings__${vp.name}__${theme}`;
        watch(page, name);
        await page.addInitScript(v => window.localStorage.setItem('dm.theme', v), theme);
        await mockArena(page);
        await page.goto('/settings/');
        await shoot(page, name);
      });
    });
  }
}
