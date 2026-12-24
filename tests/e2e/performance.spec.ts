import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { cookieFile, type E2eCookies } from './global-setup'

const cookies = JSON.parse(readFileSync(cookieFile(), 'utf-8')) as E2eCookies

const LCP_BUDGET_MS = 2_500 // DoD: LCP < 2.5s
const FID_BUDGET_MS = 100 // DoD: FID < 100ms

interface CwvWindow {
  __cwv?: { lcp: number; fid: number | null }
}

/** Install BEFORE navigation so buffered:true replays the paint/input timelines. */
function cwvInitScript() {
  const w = window as unknown as CwvWindow
  w.__cwv = { lcp: 0, fid: null }
  try {
    const lcpObs = new PerformanceObserver((list) => {
      const entries = list.getEntries()
      const last = entries[entries.length - 1]
      if (last) w.__cwv!.lcp = last.startTime
    })
    lcpObs.observe({ type: 'largest-contentful-paint', buffered: true })

    const fiObs = new PerformanceObserver((list) => {
      const first = list.getEntries()[0]
      if (first) {
        const e = first as PerformanceEventTiming
        w.__cwv!.fid = Math.max(0, e.processingStart - e.startTime)
      }
    })
    fiObs.observe({ type: 'first-input', buffered: true })
  } catch {
    // Observer unavailable — assertions below will surface a clear failure instead.
  }
}

async function loginAs(page: Page, token: string) {
  await page.context().addCookies([
    {
      name: 'authjs.session-token',
      value: token,
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
}

/**
 * Measure one protected route: fresh context → cookie → init script → cold goto
 * (waitUntil networkidle so fonts/table settle) → first input → read metrics.
 */
async function measureProtectedPage(page: Page, route: string) {
  await loginAs(page, cookies.admin)
  await page.addInitScript(cwvInitScript)
  await page.goto(route, { waitUntil: 'load' })
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()

  // Real user input (CDP): opens the account dropdown — same-page, no navigation.
  await page.getByRole('button', { name: 'Account menu' }).first().click()
  // let the first-input entry commit (rAF after handler processing)
  await page.waitForTimeout(150)

  const metrics = await page.evaluate(() => {
    const w = window as unknown as CwvWindow
    return w.__cwv ?? { lcp: -1, fid: -1 }
  })
  return metrics
}

const PROTECTED_ROUTES = [
  '/en/dashboard',
  '/en/users',
  '/en/activities',
  '/en/reception',
  '/en/approvals',
  '/en/logs',
  '/en/profile',
]

test.describe('performance — CWV budgets on protected pages (production build)', () => {
  for (const route of PROTECTED_ROUTES) {
    test(`LCP < ${LCP_BUDGET_MS}ms and FID < ${FID_BUDGET_MS}ms on ${route}`, async ({ page }) => {
      const { lcp, fid } = await measureProtectedPage(page, route)
      expect(lcp, `LCP recorded for ${route}`).toBeGreaterThan(0)
      expect(fid, `first-input recorded for ${route}`).not.toBeNull()
      test.info().annotations.push({
        type: 'perf',
        description: `${route}: LCP=${Math.round(lcp)}ms FID=${Math.round(fid ?? -1)}ms`,
      })
      expect(lcp, `${route} LCP ${Math.round(lcp)}ms must be < ${LCP_BUDGET_MS}ms`).toBeLessThan(
        LCP_BUDGET_MS
      )
      expect(
        fid ?? Number.POSITIVE_INFINITY,
        `${route} FID must be < ${FID_BUDGET_MS}ms`
      ).toBeLessThan(FID_BUDGET_MS)
    })
  }
})
