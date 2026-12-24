import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { cookieFile, type E2eCookies } from './global-setup'

const cookies = JSON.parse(readFileSync(cookieFile(), 'utf-8')) as E2eCookies

async function loginAs(page: Page, token: string) {
  // Playwright: pass EITHER url OR domain+path (both together is rejected).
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

test.describe('tier routing (unauthenticated)', () => {
  test('tier 1 passes and intl redirect works; tier 3 bounces to /en/login', async ({ page }) => {
    // '/' → intl locale redirect → home → login (unauthenticated entry point)
    await page.goto('/')
    await expect(page).toHaveURL(/\/en\/login$/)

    await page.goto('/en/dashboard')
    await expect(page).toHaveURL(/\/en\/login$/)

    await expect(page.getByRole('button', { name: /Google/i })).toBeVisible()
  })

  test('locale is preserved in the login redirect', async ({ page }) => {
    await page.goto('/it/dashboard')
    await expect(page).toHaveURL(/\/it\/login$/)
  })
})

test.describe('tier routing (inactive user)', () => {
  test('module route redirects to pending-approval, which renders', async ({ page }) => {
    await loginAs(page, cookies.inactive)
    await page.goto('/en/dashboard')
    await expect(page).toHaveURL(/\/en\/pending-approval$/)
    await expect(page.getByRole('heading', { name: 'Awaiting activation' })).toBeVisible()
  })

  test('cookie is RETAINED (the tier-2 page needs the session, §3.5)', async ({ page }) => {
    await loginAs(page, cookies.inactive)
    await page.goto('/en/pending-approval')
    await expect(page).toHaveURL(/\/en\/pending-approval$/)
    const token = (await page.context().cookies()).find((c) => c.name === 'authjs.session-token')
    expect(token?.value).toBeTruthy()
  })
})

test.describe('tier routing (suspended user)', () => {
  test('everything redirects to /suspended with the localized message', async ({ page }) => {
    await loginAs(page, cookies.suspended)
    await page.goto('/it/dashboard')
    await expect(page).toHaveURL(/\/it\/suspended$/)
    await expect(page.getByRole('heading', { name: 'Account sospeso' })).toBeVisible()
  })
})

test.describe('tier routing (active user)', () => {
  test('dashboard renders inside the AppShell; status pages bounce to dashboard', async ({
    page,
  }) => {
    await loginAs(page, cookies.active)
    await page.goto('/en/dashboard')
    await expect(page).toHaveURL(/\/en\/dashboard$/)
    // CardTitle renders as <div> (shadcn v4 card set), so match the text, not a heading role.
    await expect(page.getByText('Hello, E2E active')).toBeVisible()
    // AppShell landmarks. Desktop sidebar UserMenu is `hidden lg:flex` at the 1280px
    // default viewport? No — it IS visible at lg, and the topbar icon-only clone also is;
    // scope to the banner so the locator stays strict in both cases.
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(
      page.getByRole('banner').getByRole('button', { name: 'Account menu' })
    ).toBeVisible()

    await page.goto('/en/pending-approval')
    await expect(page).toHaveURL(/\/en\/dashboard$/)
  })

  test('JWT for a missing DB row → redirected to login (§3.5 row-missing)', async ({ page }) => {
    await loginAs(page, cookies.ghost)
    await page.goto('/en/dashboard')
    await expect(page).toHaveURL(/\/en\/login$/)
  })
})
