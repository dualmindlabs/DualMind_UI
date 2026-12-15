import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const STATS_FIXTURE = readFileSync(path.join(here, '..', '..', 'tests', 'fixtures', 'model-stats.json'), 'utf8');

/** The two Workers the harness serves (see e2e/harness.mjs). */
export const OPEN = 'http://localhost:8787';
export const PROTECTED = 'http://localhost:8788';
/** The only origins the leads API accepts besides localhost (server/leads.js ALLOWED_ORIGINS). */
export const SITE = 'https://dualmindlab.tech';
export const EARLY = 'https://early.dualmindlab.tech';

export type State = {
  signups: Record<string, unknown>[];
  leads: Record<string, unknown>[];
  data_requests: Record<string, unknown>[];
  webhook: { authorization: string | null; body: { text: string; content: string } | null }[];
  siteverify: { secret: string | null; response: string; remoteip: string | null }[];
};

/** A fresh client address per test, so rate-limit counters never leak between tests. */
export function freshIp() {
  const octet = () => 1 + Math.floor(Math.random() * 253);
  return `10.${octet()}.${octet()}.${octet()}`;
}

export async function reset(request: APIRequestContext, base: string) {
  const response = await request.post(`${base}/__e2e/reset`);
  expect(response.ok()).toBe(true);
}

export async function getState(request: APIRequestContext, base: string): Promise<State> {
  const response = await request.get(`${base}/__e2e/state`);
  expect(response.ok()).toBe(true);
  return response.json();
}

export async function control(request: APIRequestContext, base: string, action: string, data: object = {}) {
  const response = await request.post(`${base}/__e2e/${action}`, { data });
  expect(response.ok()).toBe(true);
}

/** Answers the leaderboard API with a saved real response, so the page does not need the internet. */
export async function mockStats(page: Page) {
  await page.route('https://api.dualmindlab.tech/api/arena/model-stats', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: STATS_FIXTURE,
    }),
  );
}

/** Serious and critical WCAG 2.1 A/AA violations on the page as it is now. */
export async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return results.violations.filter(v => v.impact === 'serious' || v.impact === 'critical');
}

export async function expectNoSeriousViolations(page: Page, label: string) {
  // The model marquee fades in for a couple of seconds; axe must not measure contrast mid-fade.
  await page.waitForTimeout(2500);
  const serious = await seriousViolations(page);
  expect(
    serious,
    `${label}: ${serious.map(v => `${v.id} (${v.nodes[0]?.target.join(' ')}): ${v.help}`).join('; ')}`,
  ).toEqual([]);
}

export function shot(testInfo: TestInfo, name: string) {
  return path.join(here, '..', '..', 'screenshots-e2e', `${testInfo.project.name}-${name}.png`);
}
