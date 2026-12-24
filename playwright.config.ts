import { defineConfig, devices } from '@playwright/test'
import { existsSync } from 'node:fs'
import path from 'node:path'

const setupFile = path.join(__dirname, 'tests', 'e2e', 'global-setup.ts')

export default defineConfig({
  testDir: './tests/e2e',
  testIgnore: '**/performance.spec.ts',
  fullyParallel: true,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : [['list'], ['html', { open: 'never' }]],
  globalSetup: existsSync(setupFile) ? './tests/e2e/global-setup.ts' : undefined,
  expect: { timeout: 10_000 },
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
    actionTimeout: 10_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      testIgnore: [/accessibility\.spec\.ts/, /performance\.spec\.ts/],
    },
  ],
  webServer: {
    command: 'pnpm dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      REGISTRATION_RATE_LIMIT_MAX: '1000',
      // Auth.js derives redirect origins from AUTH_URL; the LAN canonical origin would
      // bounce tier redirects off localhost (cookie domain mismatch). Pin the dev origin.
      AUTH_URL: 'http://localhost:3000',
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      // E2E must never depend on Cloudflare: Cloudflare's official always-pass TEST
      // keys replace the real .env keys for the test server only (dev skips
      // siteverify for placeholders, but real keys would trigger network calls
      // with fake browser tokens). Production keeps the real keys.
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    },
  },
})
