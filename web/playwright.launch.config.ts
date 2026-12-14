import { defineConfig, devices } from '@playwright/test';

/**
 * The launch features with their flags ON (tests/launch). The site is built with
 * VITE_FEATURE_GUEST_BATTLE=1 and VITE_FEATURE_PRIVATE_ARENA=1 (see .github/workflows/launch.yml),
 * served through the real Worker (tests/e2e/serve-dist.mjs); the backend's flags, the Turnstile
 * script and the sign-in are answered by Playwright routes. Screenshots land in ./launch-out.
 */
const PORT = Number(process.env.WEB_E2E_PORT ?? 8787);

export default defineConfig({
  testDir: './tests/launch',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'launch-out/report' }]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'retain-on-failure' },
  outputDir: 'launch-out/results',
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `node tests/e2e/serve-dist.mjs --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/design/?preview=dualmind-preview`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
