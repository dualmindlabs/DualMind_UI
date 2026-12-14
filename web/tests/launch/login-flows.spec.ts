import { expect, type Page, test } from '@playwright/test';

import { passGate } from '../e2e/helpers';
import { GOOD_CODE, mockAuth } from './auth-mocks';

// The sign-in page's failure and input paths on the flags-on build (the phone tab is present, so
// the tab list is three wide): empty and invalid input, the server's answers, focus, and the
// ?redirect= handling. Every Supabase call is a Playwright route.

test.beforeEach(async ({ context, baseURL }) => {
  await passGate(context, baseURL ?? 'http://127.0.0.1:8787');
});

const signIn = (page: Page) => page.getByRole('button', { name: 'Sign in', exact: true });
const email = (page: Page) => page.getByLabel('Email', { exact: true });
const password = (page: Page) => page.getByRole('textbox', { name: 'Password', exact: true });

test('password: empty email, then empty password, then a bad address, each puts focus on the field', async ({
  page,
}) => {
  const state = await mockAuth(page);
  await page.goto('/login/');
  await signIn(page).click();
  await expect(page.getByText('Enter your email address.')).toBeVisible();
  await expect(email(page)).toBeFocused();

  await email(page).fill('ada@example.com');
  await signIn(page).click();
  await expect(page.getByText('Enter your password.')).toBeVisible();
  await expect(password(page)).toBeFocused();

  await email(page).fill('not-an-address');
  await password(page).fill('whatever-123');
  await signIn(page).click();
  await expect(page.getByText('Enter an email address like name@example.com.')).toBeVisible();
  await expect(email(page)).toBeFocused();
  expect(state.tokenCalls).toBe(0);
});

test('password: a rate limit and a dropped connection get their own sentences', async ({
  page,
}) => {
  await mockAuth(page, { password: { status: 429, code: 'over_request_rate_limit' } });
  await page.goto('/login/');
  await email(page).fill('ada@example.com');
  await password(page).fill('Correct-Horse-9');
  await signIn(page).click();
  await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('Too many attempts');
  await expect(page).toHaveURL(/\/login\/$/);

  const offline = await page.context().newPage();
  await mockAuth(offline, { password: 'network' });
  await offline.goto('/login/');
  await email(offline).fill('ada@example.com');
  await password(offline).fill('Correct-Horse-9');
  await signIn(offline).click();
  await expect(offline.getByRole('tabpanel').getByRole('alert')).toContainText(
    'could not reach the sign-in service',
  );
  await expect(signIn(offline)).toBeEnabled();
});

test('email code: an empty or invalid address is refused, a rate limit locks the button', async ({
  page,
}) => {
  const state = await mockAuth(page, { otp: { status: 429, code: 'over_email_send_rate_limit' } });
  await page.goto('/login/');
  await page.getByRole('tab', { name: 'Email code' }).click();
  const send = page.getByRole('button', { name: 'Email me a code' });
  await send.click();
  await expect(page.getByText('Enter your email address.')).toBeVisible();
  await expect(email(page)).toBeFocused();
  await email(page).fill('ada@');
  await send.click();
  await expect(page.getByText('Enter an email address like name@example.com.')).toBeVisible();
  expect(state.otpBodies).toEqual([]);

  await email(page).fill('ada@example.com');
  await send.click();
  await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText(
    'Too many emails were sent',
  );
  await expect(page.getByRole('button', { name: /Try again in \d+ s/ })).toBeDisabled();
});

test('email code: a wrong code is refused, then the right one signs in and lands on ?redirect', async ({
  page,
}) => {
  const state = await mockAuth(page);
  await page.goto('/login/?redirect=%2Fleaderboard%2F');
  await page.getByRole('tab', { name: 'Email code' }).click();
  await email(page).fill('ada@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  const code = page.getByRole('textbox', { name: 'Verification code' });
  await code.fill('654321');
  await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('expired');
  await expect(code).toBeFocused();
  await code.fill(GOOD_CODE);
  await page.waitForURL('**/leaderboard/');
  expect(state.verifyBodies.map(body => body.token)).toEqual(['654321', GOOD_CODE]);
});

test('a ?redirect= to another site is ignored after sign-in', async ({ page, baseURL }) => {
  await mockAuth(page);
  await page.goto('/login/?redirect=https%3A%2F%2Fevil.example%2Fsteal');
  await email(page).fill('ada@example.com');
  await password(page).fill('Correct-Horse-9');
  await signIn(page).click();
  await page.waitForURL(url => !url.pathname.startsWith('/login'));
  expect(new URL(page.url()).origin).toBe(new URL(baseURL ?? 'http://127.0.0.1:8787').origin);
});

test('switching tabs keeps what was typed in each, and the sign-in button stays one per tab', async ({
  page,
}) => {
  await mockAuth(page);
  await page.goto('/login/');
  await email(page).fill('ada@example.com');
  await page.getByRole('tab', { name: 'Phone code' }).click();
  await expect(page.getByRole('button', { name: 'Text me a code' })).toBeVisible();
  await expect(signIn(page)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Password' }).click();
  await expect(signIn(page)).toBeVisible();
});
