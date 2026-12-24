/**
 * The Flatpak-sandboxed Chromium intermittently refuses the FIRST connects of a
 * run (network-service warm-up) — later contexts are stable. Warm the browser
 * stack once here so every test starts against a proven-reachable server.
 */
import { chromium } from '@playwright/test'

const BASE = process.env.BASE_URL ?? 'http://localhost:3002'

export default async function globalSetup(): Promise<void> {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    let lastError: unknown
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        await page.goto(`${BASE}/en/login`, { timeout: 15_000 })
        return
      } catch (error) {
        lastError = error
        await page.waitForTimeout(2000)
      }
    }
    throw lastError
  } finally {
    await browser.close()
  }
}
