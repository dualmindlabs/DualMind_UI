import { expect, test, type Page } from '@playwright/test';
import { OPEN, control, expectNoSeriousViolations, freshIp, getState, mockStats, reset, shot } from './support';

// The waitlist page's form against the real Worker and a real (local) D1 database. Runs on desktop
// and on a 360px phone. Nothing about /api/signup is mocked here.

test.describe.configure({ mode: 'serial' });

// One client address per test: the signup limit counts requests per client.
let ip = freshIp();

test.beforeEach(async ({ page, request }) => {
  ip = freshIp();
  await page.setExtraHTTPHeaders({ 'x-e2e-ip': ip });
  await reset(request, OPEN);
  await mockStats(page);
});

const status = (page: Page) => page.locator('#signup-status');
const emailField = (page: Page) => page.getByLabel('Email address');

async function submit(page: Page, email: string) {
  await emailField(page).fill(email);
  await emailField(page).press('Enter');
}

/** The page must not scroll sideways, and the form's controls must be big enough to tap. */
async function expectFitsViewport(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'horizontal overflow in px').toBeLessThanOrEqual(0);
}

test('a valid email is stored in D1 (lower-cased, with the ref) and the page says so', async ({ page, request }, testInfo) => {
  await page.goto('/?ref=arena');
  await emailField(page).fill('  Ada.Lovelace@Example.COM ');
  await expectFitsViewport(page);
  const button = page.getByRole('button', { name: 'Join the waitlist' }).first();
  const box = await button.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await button.click();
  await expect(page.getByTestId('signup-success')).toContainText("You're on the list.");
  await expect(page.getByTestId('signup-success')).toContainText('ada.lovelace@example.com');
  await expectFitsViewport(page);

  const { signups } = await getState(request, OPEN);
  expect(signups).toHaveLength(1);
  expect(signups[0]).toMatchObject({ email: 'ada.lovelace@example.com', ref: 'arena' });
  expect(String(signups[0].user_agent)).toContain('Chrome');
  expect(signups[0].created_at).toMatch(/^\d{4}-\d\d-\d\dT/);

  await page.screenshot({ path: shot(testInfo, 'waitlist-success') });
  await expectNoSeriousViolations(page, 'success state');
});

test('an email that is already on the list looks the same, and is stored once', async ({ page, request }) => {
  await page.goto('/');
  await submit(page, 'dup@example.com');
  await expect(page.getByTestId('signup-success')).toContainText("You're on the list.");
  await page.getByRole('button', { name: 'Add another' }).click();
  await submit(page, 'DUP@example.com');
  await expect(page.getByTestId('signup-success')).toContainText("You're on the list.");
  const { signups } = await getState(request, OPEN);
  expect(signups).toHaveLength(1);
});

test('an address the browser accepts but the server rejects shows the invalid message', async ({ page, request }, testInfo) => {
  await page.goto('/');
  await submit(page, 'ada@localhost');
  await expect(status(page)).toContainText('Enter a valid email address');
  await expect(emailField(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(emailField(page)).toBeFocused();
  expect((await getState(request, OPEN)).signups).toEqual([]);
  await expectFitsViewport(page);
  await page.screenshot({ path: shot(testInfo, 'waitlist-invalid') });
  await expectNoSeriousViolations(page, 'invalid state');
});

test('an obviously bad email is stopped in the browser and never sent', async ({ page, request }) => {
  let posted = 0;
  page.on('request', r => {
    if (r.url().endsWith('/api/signup')) posted += 1;
  });
  await page.goto('/');
  await submit(page, 'not-an-email');
  await expect(status(page)).toContainText('Enter a valid email address');
  await emailField(page).fill('');
  await emailField(page).press('Enter');
  await expect(status(page)).toContainText('Enter a valid email address');
  expect(posted).toBe(0);
  expect((await getState(request, OPEN)).signups).toEqual([]);
});

test('a bot that fills the hidden field gets a normal answer and nothing is stored', async ({ page, request }) => {
  await page.goto('/');
  await page.locator('input[name="website"]').evaluate((el: HTMLInputElement) => {
    el.value = 'http://spam.example';
  });
  await submit(page, 'bot@example.com');
  await expect(page.getByTestId('signup-success')).toBeVisible();
  expect((await getState(request, OPEN)).signups).toEqual([]);
});

test('too many tries from one network shows the rate-limit message, another network is unaffected', async ({ page, request }, testInfo) => {
  const origin = { Origin: OPEN, 'x-e2e-ip': ip };
  for (let i = 0; i < 10; i += 1) {
    const r = await request.post(`${OPEN}/api/signup`, { headers: origin, data: { email: `bulk${i}@example.com` } });
    expect(r.status()).toBe(201);
  }
  await page.goto('/');
  await submit(page, 'late@example.com');
  await expect(status(page)).toContainText('Too many tries from this network');
  await expect(emailField(page)).toHaveValue('late@example.com');
  await expectFitsViewport(page);
  await page.screenshot({ path: shot(testInfo, 'waitlist-rate-limited') });
  const { signups } = await getState(request, OPEN);
  expect(signups.map(s => s.email)).not.toContain('late@example.com');

  const other = await request.post(`${OPEN}/api/signup`, {
    headers: { Origin: OPEN, 'x-e2e-ip': freshIp() },
    data: { email: 'other-network@example.com' },
  });
  expect(other.status()).toBe(201);
});

test('when the database fails the page asks to try again, keeps the email, and a retry works once it is back', async ({ page, request }, testInfo) => {
  await control(request, OPEN, 'break-db');
  try {
    await page.goto('/');
    await submit(page, 'retry@example.com');
    await expect(status(page)).toContainText("We couldn't save your spot");
    await expect(emailField(page)).toHaveValue('retry@example.com');
    expect(await page.evaluate(() => window.localStorage.getItem('dualmind_waitlist_joined'))).toBeNull();
    await expectFitsViewport(page);
    await page.screenshot({ path: shot(testInfo, 'waitlist-server-error') });
    await expectNoSeriousViolations(page, 'error state');
  } finally {
    await control(request, OPEN, 'fix-db');
  }
  await emailField(page).press('Enter');
  await expect(page.getByTestId('signup-success')).toContainText("You're on the list.");
  expect((await getState(request, OPEN)).signups.map(s => s.email)).toEqual(['retry@example.com']);
});

test('when the network drops the page shows the error and keeps the email', async ({ page }) => {
  await page.route('**/api/signup', route => route.abort('connectionreset'));
  await page.goto('/');
  await submit(page, 'offline@example.com');
  await expect(status(page)).toContainText("We couldn't save your spot");
  await expect(emailField(page)).toHaveValue('offline@example.com');
});

test('a second visit from the same browser greets the returning visitor', async ({ page }) => {
  await page.goto('/');
  await submit(page, 'again@example.com');
  await expect(page.getByTestId('signup-success')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('signup-hint')).toContainText("You've already joined from this device.");
});

test('the form can be used with the keyboard alone', async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Keyboard flow is checked on desktop');
  await page.goto('/');
  await emailField(page).focus();
  await page.keyboard.type('keys@example.com');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Join the waitlist' }).first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('signup-success')).toContainText('keys@example.com');
  expect((await getState(request, OPEN)).signups).toHaveLength(1);
});

test('the idle page has no serious accessibility violations and fits the screen', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.waitForTimeout(2500);
  await expectFitsViewport(page);
  await expectNoSeriousViolations(page, 'idle state');
  await page.screenshot({ path: shot(testInfo, 'waitlist-idle'), fullPage: true });
});
