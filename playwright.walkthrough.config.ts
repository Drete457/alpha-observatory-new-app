import { defineConfig, devices } from '@playwright/test'

/**
 * Manual-QA walkthrough runner: drives EVERY page + function against a STABLE
 * production build on port 3002 (next dev turbopack crashes on aborted RSC
 * requests). The VSCode-browser dev server stays on 3001, untouched.
 * Run: pnpm exec playwright test --config=playwright.walkthrough.config.ts
 * Artifacts (screenshots + report.json) land in testdata/walkthrough/ (gitignored).
 */
export default defineConfig({
  testDir: './tests/walkthrough',
  testIgnore: '**/global-setup.ts',
  globalSetup: './tests/walkthrough/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  // The sandbox occasionally refuses the FIRST connection to a freshly woken
  // loopback port; one retry absorbs the transient ERR_CONNECTION_REFUSED.
  retries: 1,
  reporter: [['list']],
  timeout: 180_000,
  expect: { timeout: 20_000 },
  use: {
    // Override with BASE_URL when loopback is unreliable in your environment
    // (e.g. Flatpak-sandboxed Chromium intermittently refuses loopback connects —
    // point it at the host's LAN IP instead: BASE_URL=http://<LAN-IP>:3002).
    baseURL: process.env.BASE_URL ?? 'http://localhost:3002',
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    ...devices['Desktop Chrome'],
  },
  // Reuse an already-running server; otherwise boot the production build.
  // .env is loaded by next start itself (AUTH_SECRET etc.).
  webServer: {
    command: 'pnpm exec next start --hostname 0.0.0.0 --port 3002',
    url: `${process.env.BASE_URL ?? 'http://localhost:3002'}/en/login`,
    reuseExistingServer: true,
    timeout: 60_000,
    env: {
      NODE_ENV: 'production',
      // QA must never depend on Cloudflare: the always-pass TEST secret replaces
      // the real .env key at runtime (prod fail-closed stays exercised by unit
      // tests). The site key is build-inlined; the walkthrough never submits the
      // public registration form, so the real widget key is irrelevant here.
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    },
  },
})
