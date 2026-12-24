import { defineConfig, devices } from '@playwright/test'
import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * globalSetup is REUSED: the same fixture users + Auth.js JWE cookies work against
 * port 3100 (cookies are domain-scoped, not port-scoped; same AUTH_SECRET/.env).
 */
const setupFile = path.join(__dirname, 'tests', 'e2e', 'global-setup.ts')

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'performance.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? 'github' : [['list'], ['html', { open: 'never' }]],
  globalSetup: existsSync(setupFile) ? './tests/e2e/global-setup.ts' : undefined,
  expect: { timeout: 10_000 },
  use: {
    baseURL: 'http://localhost:3100',
    trace: 'off',
    actionTimeout: 10_000,
  },
  projects: [{ name: 'perf', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Perf run has its OWN build dir (.next-perf via NEXT_DIST_DIR in next.config.ts) so
    // `next build` never clobbers a running `next dev` chunk graph (spec D3). Build runs
    // inside webServer: Playwright polls port 3100 until `next start` answers.
    command:
      'NEXT_DIST_DIR=.next-perf pnpm exec next build && NEXT_DIST_DIR=.next-perf pnpm exec next start --port 3100',
    url: 'http://localhost:3100',
    reuseExistingServer: !process.env.CI,
    timeout: 900_000,
  },
})
