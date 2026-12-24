/**
 * Dark mode (dark-mode + dark-mode-toggle guides): the document declares both schemes,
 * the system preference is the default, and the three-state switcher pins an override
 * that persists across reloads with no flash (pre-paint inline script) and reverts to
 * system when the stored value is removed.
 */
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { cookieFile, type E2eCookies } from './global-setup'

const cookies = JSON.parse(readFileSync(cookieFile(), 'utf-8')) as E2eCookies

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

/** Open the base-ui Select with retries (a click can toggle a popup already opening). */
async function openThemeMenu(page: Page) {
  const trigger = page.getByRole('combobox', { name: /Color theme|Tema colore/ }).first()
  for (let attempt = 0; attempt < 5; attempt++) {
    if ((await page.getByRole('option').count()) > 0) return
    await trigger.click()
    try {
      await page.getByRole('option').first().waitFor({ state: 'visible', timeout: 2_000 })
      return
    } catch {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(400)
    }
  }
  throw new Error('theme menu did not open')
}

async function pickTheme(page: Page, option: string | RegExp) {
  await openThemeMenu(page)
  await page.getByRole('option', { name: option }).click()
}

test.describe('color scheme', () => {
  test.use({ colorScheme: 'dark' })

  test('system dark preference themes the page without any stored override', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/en/dashboard')
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({
      timeout: 30_000,
    })
    // class attribute + native color-scheme both follow the OS preference:
    await expect(page.locator('html')).toHaveClass(/dark/)
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(
      'dark'
    )
    // No explicit override stored yet (next-themes only persists on setTheme).
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBeNull()
  })

  test('switcher pins light/dark, survives reload, and reverts to system', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/en/dashboard')
    const trigger = page.getByRole('combobox', { name: 'Color theme' }).first()
    await expect(trigger).toBeVisible({ timeout: 30_000 })
    // Hydration gate: the mounted flag flips the trigger text to "System (Dark)".
    await expect(trigger).toContainText('System', { timeout: 30_000 })

    // Pin Light against the dark OS preference.
    await pickTheme(page, /^Light$/)
    await expect(page.locator('html')).toHaveClass(/light/)
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('light')

    // Reload: the pre-paint script applies the stored value (no dark flash class).
    await page.goto('/en/dashboard')
    await expect(trigger).toContainText('Light', { timeout: 30_000 })
    await expect(page.locator('html')).toHaveClass(/light/)
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(
      'light'
    )

    // Pin Dark, then revert to System — next-themes stores "system" explicitly.
    await pickTheme(page, /^Dark$/)
    await expect(page.locator('html')).toHaveClass(/dark/)
    await pickTheme(page, /System/)
    await expect(page.locator('html')).toHaveClass(/dark/)
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('system')
  })

  test('localized on it', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/it/dashboard')
    const trigger = page.getByRole('combobox', { name: 'Tema colore' }).first()
    await expect(trigger).toBeVisible({ timeout: 30_000 })
    // Hydration gate: mounted flag renders the resolved-scheme label.
    await expect(trigger).toContainText('Sistema', { timeout: 30_000 })
    await openThemeMenu(page)
    await expect(page.getByRole('option', { name: 'Scuro', exact: true })).toBeVisible()
    await expect(page.getByRole('option', { name: 'Chiaro', exact: true })).toBeVisible()
  })
})
