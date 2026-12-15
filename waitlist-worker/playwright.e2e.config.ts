import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against the REAL Worker: e2e/harness.mjs serves worker.js with a local D1
 * database, the built page (dist/, so run `npm run build` first), and fake Turnstile and webhook
 * services. No signup or lead endpoint is mocked in the browser here (tests/ does that).
 *
 *   npm run build && npx playwright test -c playwright.e2e.config.ts
 *
 * Screenshots land in ./screenshots-e2e.
 */
const chromiumArgs = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'];

export default defineConfig({
  testDir: './e2e/tests',
  outputDir: './test-results-e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-e2e' }]] : 'list',
  use: {
    baseURL: 'http://localhost:8787',
    trace: 'retain-on-failure',
    launchOptions: { args: chromiumArgs },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    {
      name: 'mobile',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: 'node e2e/harness.mjs',
    url: 'http://localhost:8787/',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
