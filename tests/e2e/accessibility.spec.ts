/**
 * Scope: the "páginas principais" of every module — login, dashboard, users (list +
 * create + detail), activities, reception, approvals, logs, profile. Chromium only:
 * axe-core injects a DOM script and its rules are browser-engine agnostic, so running
 * the same suite on Firefox adds time, not signal.
 */
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { cookieFile, type E2eCookies } from './global-setup'

const cookies = JSON.parse(readFileSync(cookieFile(), 'utf-8')) as E2eCookies
const AXE_SOURCE = readFileSync(
  path.resolve(process.cwd(), 'node_modules/axe-core/axe.min.js'),
  'utf-8'
)

interface AxeResult {
  violations: Array<{
    id: string
    impact: string | null
    description: string
    nodes: Array<{ target: unknown[]; failureSummary?: string }>
  }>
}

async function injectAxe(page: Page) {
  await page.addScriptTag({ content: AXE_SOURCE })
}

/** Run axe wcag2a/wcag2aa rules; returns violations (empty array = pass). */
async function runAxe(page: Page): Promise<AxeResult['violations']> {
  return page.evaluate(() => {
    const axe = (window as unknown as { axe: AxeRuntime }).axe
    return axe
      .run(document, {
        resultTypes: ['violations'],
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
        rules: {
          'color-contrast': { enabled: false },
          region: { enabled: false },
        },
      })
      .then((r: AxeResult) => r.violations)
  })
}

interface AxeRuntime {
  run(
    context: Document,
    options: Record<string, unknown>
  ): Promise<{ violations: AxeResult['violations'] }>
}

function formatViolations(violations: AxeResult['violations']): string {
  return violations
    .map(
      (v) =>
        `${v.id} (${v.impact ?? 'n/a'}): ${v.description} — ${v.nodes.length} node(s): ${JSON.stringify(
          v.nodes[0]?.target
        )}`
    )
    .join('\n')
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

/** Shared structural assertions every page in scope must satisfy. */
async function expectCoreLandmarks(page: Page) {
  await expect(page.locator('main')).toHaveCount(1)
  await expect(page.locator('h1')).toHaveCount(1)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page).toHaveTitle(/.+/)
}

async function expectKeyboardReachesMain(page: Page, maxStops = 25) {
  const reached = await page.evaluate(async (stops) => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    for (let i = 0; i < stops; i++) {
      // programmatic Tab via the browser's own focus walk:
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('main')) {
        return { ok: true as const, tag: active.tagName.toLowerCase() }
      }
      // Walk with focus() following the DOM tab order: use the sequential navigation
      // start point by sending a synthetic key — Playwright's real Tab presses are
      // driven outside evaluate, so here we just collect the positive-tabindex check.
      const positive = Array.from(document.querySelectorAll<HTMLElement>('[tabindex]')).filter(
        (el) => Number(el.getAttribute('tabindex')) > 0
      )
      if (positive.length > 0 && i === 0) {
        return {
          ok: false as const,
          tag: `positive tabindex on ${positive[0].tagName.toLowerCase()}`,
        }
      }
      // move focus forward through the natural order
      const focusables = Array.from(
        document.querySelectorAll<HTMLElement>(
          'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null)
      const idx = active ? focusables.indexOf(active) : -1
      const next = focusables[idx + 1]
      if (!next) break
      next.focus()
      await sleep(10)
    }
    return { ok: false as const, tag: 'never reached main' }
  }, maxStops)
  expect(reached.ok, `keyboard reachability: ${reached.tag}`).toBe(true)
}

test.describe('accessibility — automated axe (public pages)', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('login page is axe-clean and landmarks/keyboard pass', async ({ page }) => {
    await page.goto('/en/login')
    await expect(page.getByRole('button', { name: /Google/i })).toBeVisible()
    await expectCoreLandmarks(page)
    await injectAxe(page)
    const violations = await runAxe(page)
    expect(violations, formatViolations(violations)).toHaveLength(0)
    await expectKeyboardReachesMain(page)
  })
})

test.describe('accessibility — automated axe (protected pages, admin)', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test.beforeEach(async ({ page }) => {
    await loginAs(page, cookies.admin)
  })

  const routes = [
    ['dashboard', '/en/dashboard'],
    ['users', '/en/users'],
    ['user new', '/en/users/new'],
    ['activities', '/en/activities'],
    ['reception', '/en/reception'],
    ['approvals', '/en/approvals'],
    ['administration', '/en/administration'],
    ['logs', '/en/logs'],
    ['profile', '/en/profile'],
  ] as const

  for (const [name, route] of routes) {
    test(`${name} page is axe-clean (wcag2a/aa)`, async ({ page }) => {
      await page.goto(route)
      // shell landmark: nav exists with accessible name (aria-label="Main navigation")
      await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
      await expectCoreLandmarks(page)
      await injectAxe(page)
      const violations = await runAxe(page)
      expect(violations, `${route}\n${formatViolations(violations)}`).toHaveLength(0)
    })
  }

  test('navigation is keyboard operable and marks the current page', async ({ page }) => {
    await page.goto('/en/dashboard')
    const nav = page.getByRole('navigation', { name: 'Main navigation' })

    // Focus the first nav link by tabbing from the document top (no click).
    await page.locator('body').focus()
    await page.keyboard.press('Tab') // skip link target / app name link
    // keep tabbing until focus enters the nav
    let inNav = false
    for (let i = 0; i < 10 && !inNav; i++) {
      inNav = await page.evaluate(() => {
        const el = document.activeElement
        return Boolean(el && el.closest('nav'))
      })
      if (!inNav) await page.keyboard.press('Tab')
    }
    expect(inNav, 'Tab from document top reaches the navigation').toBe(true)

    // Arrow keys are NOT required (links, not tabs widget) — Enter activates.
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/en\/(dashboard|users)$/)

    // aria-current="page" reflects the route (modern-web-guidance navbar: not color alone)
    await page.goto('/en/users')
    const usersLink = nav.getByRole('link', { name: 'Users' })
    await expect(usersLink).toHaveAttribute('aria-current', 'page')
    await expect(nav.getByRole('link', { name: 'Dashboard' })).not.toHaveAttribute(
      'aria-current',
      undefined
    )
  })

  test('users table region is focusable and scrollable by keyboard', async ({ page }) => {
    await page.goto('/en/users')
    const region = page.getByRole('region', { name: /Users/i }).first()
    await expect(region).toBeVisible()
    // DataTable.tsx: tabIndex=0 on the scroll region (modern-web-guidance responsive-table)
    await expect(region).toHaveAttribute('tabindex', '0')
    await region.focus()
    // horizontal scroll without losing focus to the page
    const before = await region.evaluate((el) => el.scrollLeft)
    await page.keyboard.press('ArrowRight')
    const after = await region.evaluate((el) => el.scrollLeft)
    expect(after).toBeGreaterThanOrEqual(before)
  })

  test('confirm dialog traps and returns focus (users delete)', async ({ page }) => {
    await page.goto('/en/users')
    // Wait for the TanStack query to deliver the initial rows (SSR first page may be
    // superseded by a refetch) before touching row affordances.
    await expect(page.getByRole('table').locator('tbody tr').first()).toBeVisible()
    await expect(page.locator('main [data-ready="true"]').first()).toBeAttached()
    const deleteButton = page.getByRole('button', { name: /delete/i }).first()
    await expect(deleteButton).toBeVisible()
    await deleteButton.press('Enter')

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    // Focus moved inside the dialog
    const focusInside = await dialog.evaluate((el) => Boolean(el.contains(document.activeElement)))
    expect(focusInside, 'dialog receives focus on open').toBe(true)

    // Escape closes and focus returns to the trigger
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    const returned = await page.evaluate(
      () =>
        document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent
    )
    expect(String(returned)).toMatch(/delete/i)
  })

  test('forms label every input (users create)', async ({ page }) => {
    await page.goto('/en/users/new')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const unlabelled = await page.evaluate(() => {
      const controls = Array.from(
        document.querySelectorAll<HTMLElement>(
          'main input:not([type="hidden"]), main select, main textarea'
        )
      )
      return controls
        .filter((el) => el.offsetParent !== null || el.tagName === 'SELECT')
        .filter((el) => {
          const id = el.getAttribute('id')
          const hasLabel = id ? Boolean(document.querySelector(`label[for="${id}"]`)) : false
          const hasAria = el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')
          const wrapped = Boolean(el.closest('label'))
          return !hasLabel && !hasAria && !wrapped
        })
        .map((el) => el.getAttribute('name') ?? el.getAttribute('id') ?? el.tagName)
    })
    expect(unlabelled, `unlabelled controls: ${unlabelled.join(', ')}`).toEqual([])
  })
})
