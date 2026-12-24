/**
 * Social networks journeys:
 *  - public registration: multi-select + per-network handle inputs; blank handles
 *    are silently dropped; entries stored on the pending row;
 *  - users create/edit: entries saved, visible on the detail card, removable;
 *  - admin settings: append-only catalog (create + deactivate, NO delete button),
 *    deactivated network disappears from new picks.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { cookieFile, type E2eCookies } from './global-setup'

for (const file of ['.env.local', '.env']) {
  const p = path.join(process.cwd(), file)
  if (existsSync(p)) dotenv.config({ path: p })
}
const databaseUrl = process.env.DATABASE_URL

const cookies = JSON.parse(readFileSync(cookieFile(), 'utf-8')) as E2eCookies

let conn: mysql.Connection

/**
 * The catalog is live data: human testers may deactivate a seeded network at any time
 * (append-only design), so the journeys must not hardcode which names are ACTIVE.
 * beforeAll reads the current active set and the tests drive whatever is offered.
 */
let activeNames: string[] = []

test.beforeAll(async () => {
  if (databaseUrl) {
    conn = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false })
    const [rows] = await conn.execute(
      'SELECT name FROM settings_social_networks WHERE is_active = 1 ORDER BY name'
    )
    activeNames = (rows as Array<{ name: string }>).map((r) => r.name)
  }
})

test.afterAll(async () => {
  if (conn) {
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-social-cleanup'"
    )
    await conn.execute("DELETE FROM users WHERE email LIKE 'e2e-social-%@alpha.test'")
    await conn.execute(
      "DELETE FROM pending_registrations WHERE email LIKE 'e2e-social-%@alpha.test'"
    )
    await conn.execute("DELETE FROM settings_social_networks WHERE name LIKE 'E2E Net%'")
    await conn.end()
  }
})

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

function uniqueEmail(label: string) {
  return `e2e-social-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@alpha.test`
}

/** Multi-select trigger is a button with id; options toggle on click. */
async function toggleNetwork(page: Page, triggerId: string, name: string) {
  await page.locator(`#${triggerId}`).click()
  await page.getByRole('option', { name, exact: true }).click()
  await page.keyboard.press('Escape')
}

test.describe('public registration social networks', () => {
  test.skip(!databaseUrl, 'DATABASE_URL not configured')

  test('pick two networks → two labeled inputs; blank handle dropped; stored on submit', async ({
    page,
  }) => {
    test.skip(activeNames.length < 2, 'catalog needs at least two active networks')
    const email = uniqueEmail('reg')
    const [first, second] = activeNames
    await page.goto('/en/registration')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    await toggleNetwork(page, 'registration_social_networks', first)
    await toggleNetwork(page, 'registration_social_networks', second)

    const firstInput = page.getByLabel(first, { exact: true })
    const secondInput = page.getByLabel(second, { exact: true })
    await expect(firstInput).toBeVisible()
    await expect(secondInput).toBeVisible()
    await firstInput.fill('@e2e_registrant')
    // Second network left BLANK → selection must not be saved (product rule).

    await page.getByLabel('Full name').fill('E2E Social Registrant')
    await page.getByLabel('Email').fill(email)
    await page.getByRole('button', { name: 'Submit registration' }).click()
    await expect(page).toHaveURL(/\/en\/registration\/success$/)

    const [rows] = await conn.execute('SELECT social FROM pending_registrations WHERE email = ?', [
      email,
    ])
    const stored = rows as Array<{ social: string | null }>
    expect(stored).toHaveLength(1)
    const entries =
      typeof stored[0].social === 'string' ? JSON.parse(stored[0].social) : stored[0].social
    expect(entries).toEqual([{ platform: first, handle: '@e2e_registrant' }])
  })

  test('remove button drops a selection and its input', async ({ page }) => {
    test.skip(activeNames.length < 1, 'catalog has no active networks')
    const pick = activeNames[0]
    await page.goto('/en/registration')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    await toggleNetwork(page, 'registration_social_networks', pick)
    await expect(page.getByLabel(pick, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: `Remove ${pick}`, exact: true }).click()
    await expect(page.getByLabel(pick, { exact: true })).toHaveCount(0)
  })
})

test.describe('users create/edit social networks (admin)', () => {
  test.skip(!databaseUrl, 'DATABASE_URL not configured')

  test('create with handles → detail card shows them; edit removes one', async ({ page }) => {
    test.skip(activeNames.length < 2, 'catalog needs at least two active networks')
    const [first, second] = activeNames
    const email = uniqueEmail('user')
    await loginAs(page, cookies.admin)
    await page.goto('/en/users/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    await page.getByLabel('Full name').fill('E2E Social User')
    await page.getByLabel('Email').fill(email)
    await page.locator('#role_id').click()
    await page.getByRole('option', { name: 'Read', exact: true }).click()

    await toggleNetwork(page, 'user_social_networks', first)
    await toggleNetwork(page, 'user_social_networks', second)
    await page.getByLabel(first, { exact: true }).fill('@e2e_user')
    await page.getByLabel(second, { exact: true }).fill('e2e.insta')

    await page.getByRole('button', { name: 'Create user' }).click()
    await expect(page).toHaveURL(/\/en\/users\/[0-9a-f-]{36}$/)

    // Detail card lists both entries.
    await expect(page.getByText('@e2e_user')).toBeVisible()
    await expect(page.getByText('e2e.insta')).toBeVisible()

    const [rows] = await conn.execute('SELECT id FROM users WHERE email = ?', [email])
    const userId = (rows as Array<{ id: string }>)[0].id

    // Edit: remove the second network, keep the first. Force a FULL document load —
    // the client-side RSC transition can briefly keep the previous page's DOM alive
    // alongside the new one (duplicate ids/labels flake strict locators).
    await page.goto(`/en/users/${userId}/edit`)
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await expect(page.locator('input[id^="user_social_handle_"]')).toHaveCount(2)
    const firstInput = page.locator(`label:text-is("${first}") + div input`)
    await expect(firstInput).toHaveValue('@e2e_user')
    await page.getByRole('button', { name: `Remove ${second}` }).click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page).toHaveURL(new RegExp(`/en/users/${userId}$`))
    await expect(page.getByText('@e2e_user')).toBeVisible()
    await expect(page.getByText('e2e.insta')).toHaveCount(0)

    const [social] = await conn.execute(
      'SELECT platform, handle FROM user_social WHERE user_id = ? ORDER BY platform',
      [userId]
    )
    expect(social).toEqual([{ platform: first, handle: '@e2e_user' }])
  })
})

test.describe('admin settings catalog (append-only)', () => {
  test.skip(!databaseUrl, 'DATABASE_URL not configured')

  test('create network → appears in registration picker; deactivate → gone; NO delete button', async ({
    page,
  }) => {
    const name = `E2E Net ${Date.now() % 100000}`
    await loginAs(page, cookies.admin)
    await page.goto('/en/administration/settings')
    await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })

    const section = page.locator('section', { hasText: 'Social networks' }).last()
    await section.getByRole('button', { name: 'New network' }).click()
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.getByLabel('Name', { exact: true }).fill(name)
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByText('Social network created')).toBeVisible()

    // Append-only: no delete affordance anywhere in the section.
    await expect(section.getByRole('button', { name: /delete/i })).toHaveCount(0)

    // The new network is offered on the public registration form.
    await page.goto('/en/registration')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.locator('#registration_social_networks').click()
    await expect(page.getByRole('option', { name, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')

    // Deactivate it in settings → no longer offered.
    await page.goto('/en/administration/settings')
    await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
    const row = page.getByRole('row', { name: new RegExp(name) })
    await row.getByRole('button', { name: 'Deactivate network' }).click()
    await expect(page.getByText('Social network deactivated')).toBeVisible()

    await page.goto('/en/registration')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.locator('#registration_social_networks').click()
    await expect(page.getByRole('option', { name, exact: true })).toHaveCount(0)
  })
})
