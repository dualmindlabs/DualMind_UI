import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

import { passGate, settle, storeTheme } from '../e2e/helpers';
import { GOOD_CODE, mockAuth } from './auth-mocks';

// The "Phone code" sign-in tab with VITE_FEATURE_PHONE_SIGNIN on: the tab itself, every way the
// number can be wrong, the send and the check, the failures the server can answer, the cooldown,
// and the page in both themes on a desktop and on a phone. No SMS is ever sent: every Supabase
// call is a Playwright route.

const OUT = 'launch-out/shots';
const NUMBER = '+91 98765 43210';

test.beforeEach(async ({ context, baseURL }) => {
  await passGate(context, baseURL ?? 'http://127.0.0.1:8787');
});

async function openPhone(page: Page, query = '') {
  await page.goto(`/login/${query}`);
  await page.getByRole('tab', { name: 'Phone code' }).click();
  return page.getByLabel('Phone number');
}

const sendButton = (page: Page) => page.getByRole('button', { name: 'Text me a code' });
const alert = (page: Page) => page.getByRole('tabpanel').getByRole('alert');

test('the tab is there, and the divider says email or phone', async ({ page }) => {
  await mockAuth(page);
  await page.goto('/login/');
  await expect(page.getByRole('tab', { name: 'Phone code' })).toBeVisible();
  await expect(page.getByText('or with your email or phone', { exact: true })).toBeVisible();
  // Password stays the default; the phone tab opens on a click.
  await expect(page.getByRole('tab', { name: 'Password' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const field = await openPhone(page);
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('type', 'tel');
  await expect(field).toHaveAttribute('autocomplete', 'tel');
  await expect(page.getByText('Only +91 numbers can sign in this way for now.')).toBeVisible();
});

test('the tabs work with the arrow keys', async ({ page }) => {
  await mockAuth(page);
  await page.goto('/login/');
  await page.getByRole('tab', { name: 'Password' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Email code' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Phone code' })).toBeFocused();
  // Arrow keys only move focus; Enter picks the tab.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'Phone code' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('Phone number')).toBeVisible();
});

test('an empty number, a number without +, and a number outside +91 each get a plain error', async ({
  page,
}) => {
  const state = await mockAuth(page);
  const field = await openPhone(page);

  await sendButton(page).click();
  await expect(page.getByText('Enter your phone number.')).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid', 'true');

  await field.fill('9876543210');
  await sendButton(page).click();
  await expect(
    page.getByText('Start with the country code, for example +91 98765 43210.'),
  ).toBeVisible();

  await field.fill('+1 415 555 0100');
  await sendButton(page).click();
  await expect(
    page.getByText('only available for numbers with the country code +91'),
  ).toBeVisible();
  await expect(field).toBeFocused();

  await field.fill('+91 12');
  await sendButton(page).click();
  await expect(
    page.getByText('only available for numbers with the country code +91'),
  ).toBeVisible();

  // Typing clears the error; nothing was ever sent.
  await field.fill('+91 9');
  await expect(page.getByText('only available for numbers with the country code +91')).toHaveCount(
    0,
  );
  expect(state.otpBodies).toEqual([]);
  await page.screenshot({ path: `${OUT}/phone-1-invalid.png` });
});

test('a valid +91 number gets a code, and the right code signs in', async ({ page }) => {
  const state = await mockAuth(page);
  const field = await openPhone(page, '?redirect=%2Fmodels%2F');
  await field.fill(NUMBER);
  await sendButton(page).click();

  await expect(
    page.getByRole('status').filter({ hasText: 'We sent a 6-digit code to +91 98765 43210' }),
  ).toBeVisible();
  expect(state.otpBodies).toHaveLength(1);
  expect(state.otpBodies[0]).toMatchObject({ phone: '+919876543210' });
  const code = page.getByRole('textbox', { name: 'Verification code' });
  await expect(code).toBeFocused();
  await expect(page.getByRole('button', { name: /Resend in \d+ s/ })).toBeDisabled();
  await page.screenshot({ path: `${OUT}/phone-2-code-step.png` });

  await code.fill(GOOD_CODE);
  await page.waitForURL('**/models/');
  expect(state.verifyBodies).toHaveLength(1);
  expect(state.verifyBodies[0]).toMatchObject({
    phone: '+919876543210',
    token: GOOD_CODE,
    type: 'sms',
  });
});

test('a wrong code says so, clears the boxes and puts the cursor back', async ({ page }) => {
  const state = await mockAuth(page, { wrongCode: { status: 403, code: 'otp_expired' } });
  const field = await openPhone(page);
  await field.fill(NUMBER);
  await sendButton(page).click();
  const code = page.getByRole('textbox', { name: 'Verification code' });
  await code.fill('000000');
  await expect(alert(page)).toContainText('That code or link has expired');
  await expect(code).toHaveValue('');
  await expect(code).toBeFocused();
  await expect(page).toHaveURL(/\/login\/$/);
  expect(state.verifyBodies).toHaveLength(1);
  // The person can try again at once.
  await code.fill(GOOD_CODE);
  await page.waitForURL(url => !url.pathname.startsWith('/login'));
});

test('a code that is too short is refused before any request', async ({ page }) => {
  const state = await mockAuth(page);
  const field = await openPhone(page);
  await field.fill(NUMBER);
  await sendButton(page).click();
  const code = page.getByRole('textbox', { name: 'Verification code' });
  await code.fill('123');
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page.getByText('Enter all 6 digits.')).toBeVisible();
  await expect(code).toBeFocused();
  expect(state.verifyBodies).toEqual([]);
});

test('a way back changes the number, and the new number is the one used', async ({ page }) => {
  const state = await mockAuth(page);
  const field = await openPhone(page);
  await field.fill(NUMBER);
  await sendButton(page).click();
  await page.getByRole('button', { name: 'Use a different number' }).click();
  const again = page.getByLabel('Phone number');
  await expect(again).toBeVisible();
  await again.fill('+91 91234 56789');
  await sendButton(page).click();
  await expect(page.getByText('We sent a 6-digit code to +91 91234 56789')).toBeVisible();
  expect(state.otpBodies.map(body => body.phone)).toEqual(['+919876543210', '+919123456789']);
});

test('the server turning the number down shows a plain sentence and keeps the form', async ({
  page,
}) => {
  await mockAuth(page, { otp: { status: 400, code: 'sms_send_failed' } });
  const field = await openPhone(page);
  await field.fill(NUMBER);
  await sendButton(page).click();
  await expect(alert(page)).toContainText('We could not send a text message to that number');
  await expect(field).toHaveValue(NUMBER);
  await expect(sendButton(page)).toBeEnabled();
});

test('a rate limit says to wait and locks the button with a countdown', async ({ page }) => {
  await mockAuth(page, { otp: { status: 429, code: 'over_sms_send_rate_limit' } });
  const field = await openPhone(page);
  await field.fill(NUMBER);
  await sendButton(page).click();
  await expect(alert(page)).toContainText('Too many codes were sent');
  const locked = page.getByRole('button', { name: /Try again in \d+ s/ });
  await expect(locked).toBeDisabled();
  await page.screenshot({ path: `${OUT}/phone-3-rate-limited.png` });
});

test('a dropped connection says so instead of failing silently', async ({ page }) => {
  await mockAuth(page, { otp: 'network' });
  const field = await openPhone(page);
  await field.fill(NUMBER);
  await sendButton(page).click();
  await expect(alert(page)).toContainText('could not reach the sign-in service');
  await expect(sendButton(page)).toBeEnabled();
});

for (const theme of ['dark', 'light'] as const) {
  for (const size of [
    { name: 'desktop', width: 1280, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ]) {
    test(`axe and overflow: phone tab and code step, ${theme} ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await storeTheme(page, theme);
      await mockAuth(page);
      const field = await openPhone(page);
      await field.fill('+1');
      await sendButton(page).click();
      await expect(
        page.getByText('only available for numbers with the country code +91'),
      ).toBeVisible();
      await settle(page, 400);
      for (const step of ['form', 'code'] as const) {
        if (step === 'code') {
          await field.fill(NUMBER);
          await sendButton(page).click();
          await expect(page.getByRole('textbox', { name: 'Verification code' })).toBeFocused();
        }
        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        expect(results.violations).toEqual([]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
        await page.screenshot({
          path: `${OUT}/phone-${theme}-${size.name}-${step}.png`,
          fullPage: true,
        });
      }
    });
  }
}
