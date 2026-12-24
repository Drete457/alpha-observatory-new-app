/**
 * Covered journeys:
 *  - list renders fixture users inside the shell (nav Users link present);
 *  - search filter narrows rows;
 *  - create → detail redirect → DB row + trigger audit row;
 *  - edit pre-fills and saves (updated value visible + DB);
 *  - soft delete via ConfirmDialog → row disappears, deleted_at/deleted_by_id set;
 *  - Read-role user: no create/delete affordances, /users/new bounces to /users,
 *    CSV export route 403 (exports.csv missing);
 *  - Admin CSV export downloads header + rows.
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

test.beforeAll(async () => {
  if (databaseUrl) {
    conn = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false })
  }
})

test.afterAll(async () => {
  if (conn) {
    // Hard cleanup of spec users (audit rows stay — append-only, agent marks them).
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-users-cleanup'"
    )
    await conn.execute("DELETE FROM users WHERE email LIKE 'e2e-user-%@alpha.test'")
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

async function openUsers(page: Page, locale = 'en') {
  await page.goto(`/${locale}/users`)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
}

function uniqueUser(label: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  return {
    full_name: `E2E User ${label}`,
    email: `e2e-user-${label}-${stamp}@alpha.test`,
  }
}

/**
 * Selects are id-targeted (the shadcn/base-ui trigger is a combobox BUTTON; Playwright's
 * label engine is input-centric) — every UserForm trigger renders with id={field}.
 */
async function selectOption(page: Page, fieldId: string, option: string) {
  await page.locator(`#${fieldId}`).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test.describe('users list (admin)', () => {
  test('renders users inside the shell with the nav link and fixture rows', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await openUsers(page)
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible()
    // Sidebar nav is live (available: true)
    await expect(page.getByRole('complementary').getByRole('link', { name: 'Users' })).toBeVisible()
    // fixture users visible (E2E admin + E2E active)
    await expect(page.getByRole('link', { name: 'E2E admin' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'E2E active' })).toBeVisible()
  })

  test('search filter narrows rows; clear restores', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await openUsers(page)
    await page.getByRole('searchbox').fill('E2E admin')
    await page.getByRole('button', { name: 'Apply filters' }).click()
    await expect(page.getByRole('link', { name: 'E2E admin' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'E2E active' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Clear' }).click()
    await expect(page.getByRole('link', { name: 'E2E active' })).toBeVisible()
  })

  test('localized on it', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/it/users')
    await expect(page.getByRole('heading', { name: 'Utenti' })).toBeVisible()
  })
})

test.describe('create / edit / delete (admin)', () => {
  test('create → detail + DB row + trigger audit', async ({ page }) => {
    const user = uniqueUser('create')
    await loginAs(page, cookies.admin)
    await openUsers(page)
    await page.getByRole('link', { name: 'New user' }).click()
    await expect(page).toHaveURL(/\/en\/users\/new$/)
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    await page.getByLabel('Full name').fill(user.full_name)
    await page.getByLabel('Email').fill(user.email)
    await selectOption(page, 'role_id', 'Read')

    await page.getByRole('button', { name: 'Create user' }).click()

    // redirected to the detail page (name in heading, success toast)
    await expect(page).toHaveURL(/\/en\/users\/[0-9a-f-]{36}$/)
    await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(user.full_name)
    await expect(page.getByText('User created')).toBeVisible()

    const [rows] = await conn.execute(
      'SELECT id, email, status, role_id FROM users WHERE email = ?',
      [user.email]
    )
    const created = rows as Array<{ id: string; email: string; status: string; role_id: string }>
    expect(created).toHaveLength(1)
    expect(created[0].status).toBe('active') // DB default when the form leaves status unset
    expect(created[0].role_id).toBe('10000000-0000-4000-8000-000000000003')

    const [audits] = await conn.execute(
      "SELECT action FROM audit_logs WHERE entity_type='users' AND entity_id = ?",
      [created[0].id]
    )
    expect((audits as Array<{ action: string }>).map((a) => a.action)).toContain('create')
  })

  test('duplicate email surfaces ALREADY_EXISTS and keeps the form', async ({ page }) => {
    await loginAs(page, cookies.admin)
    // reuse the created user's email against the fixture admin's email
    await page.goto('/en/users/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.getByLabel('Full name').fill('E2E Dup')
    await page.getByLabel('Email').fill('e2e-admin@alpha.test')
    await selectOption(page, 'role_id', 'Read')
    await page.getByRole('button', { name: 'Create user' }).click()

    await expect(page.getByText('This email is already in use')).toBeVisible()
    await expect(page).toHaveURL(/\/en\/users\/new$/)
    const [rows] = await conn.execute('SELECT id FROM users WHERE email = ?', [
      'e2e-admin@alpha.test',
    ])
    expect(rows).toHaveLength(1)
  })

  test('edit pre-fills, saves, clears occupation', async ({ page }) => {
    const user = uniqueUser('edit')
    await loginAs(page, cookies.admin)
    // create via UI to get an id fast
    await page.goto('/en/users/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.getByLabel('Full name').fill(user.full_name)
    await page.getByLabel('Email').fill(user.email)
    await selectOption(page, 'role_id', 'Editor')
    await page.getByLabel('Occupation').fill('Temp job')
    await page.getByRole('button', { name: 'Create user' }).click()
    await expect(page).toHaveURL(/\/en\/users\/[0-9a-f-]{36}$/)

    // open edit — pre-filled values (detail card's Edit link)
    await page.getByRole('link', { name: 'Edit' }).first().click()
    await expect(page).toHaveURL(/\/en\/users\/[0-9a-f-]{36}\/edit$/)
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await expect(page.getByLabel('Full name')).toHaveValue(user.full_name)
    await expect(page.getByLabel('Occupation')).toHaveValue('Temp job')

    await page.getByLabel('Occupation').fill('')
    await page.getByLabel('Local time / availability').fill('mornings')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('User updated')).toBeVisible()

    const [rows] = await conn.execute('SELECT occupation, local_hour FROM users WHERE email = ?', [
      user.email,
    ])
    const updated = rows as Array<{ occupation: string | null; local_hour: string | null }>
    expect(updated[0]?.occupation).toBeNull()
    expect(updated[0]?.local_hour).toBe('mornings')
  })

  test('soft delete: confirm dialog → toast, row gone, deleted_at set', async ({ page }) => {
    const user = uniqueUser('delete')
    await loginAs(page, cookies.admin)
    await page.goto('/en/users/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.getByLabel('Full name').fill(user.full_name)
    await page.getByLabel('Email').fill(user.email)
    await selectOption(page, 'role_id', 'Read')
    await page.getByRole('button', { name: 'Create user' }).click()
    await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(user.full_name)

    // search for the row and hit its delete button
    await openUsers(page)
    await page.getByRole('searchbox').fill(user.full_name)
    await page.getByRole('button', { name: 'Apply filters' }).click()
    const row = page.getByRole('row').filter({ hasText: user.email })
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: 'Delete' }).click()

    const dialog = page.getByRole('dialog')
    await expect(
      dialog.getByText(new RegExp(`delete ${user.full_name.replace(/ /g, '\\s')}`))
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Delete' }).click()

    await expect(page.getByText('User deleted')).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: user.email })).toHaveCount(0)

    const [rows] = await conn.execute(
      'SELECT deleted_at, deleted_by_id FROM users WHERE email = ?',
      [user.email]
    )
    const deleted = rows as Array<{ deleted_at: string | null; deleted_by_id: string | null }>
    expect(deleted[0]?.deleted_at).not.toBeNull()
    expect(deleted[0]?.deleted_by_id).toBe('e2e00000-0000-4000-8000-000000000005') // admin fixture
  })
})

test.describe('csv export', () => {
  test('admin downloads a CSV containing users', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await openUsers(page)
    // export is a Button rendered as <a download> → role=link
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Export CSV' }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/^alpha-observatory-users-\d{4}-\d{2}-\d{2}\.csv$/)
    const stream = await download.createReadStream()
    let text = ''
    for await (const chunk of stream) text += String(chunk)
    expect(text.split('\r\n')[0]).toContain('Full name,Email,Followed by,Country')
    expect(text).toContain('e2e-admin@alpha.test')

    const [rows] = await conn.execute(
      "SELECT action FROM audit_logs WHERE action='export' AND entity_type='users' ORDER BY occurred_at DESC LIMIT 1"
    )
    expect(rows).toHaveLength(1) // manual export audit row (login/logout precedent)
  })
})

test.describe('least privilege (Read role)', () => {
  test('no create/delete/export affordances; new-page bounces; export route 403', async ({
    page,
  }) => {
    await loginAs(page, cookies.active) // Read role fixture
    await openUsers(page)
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'New user' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Export CSV' })).toHaveCount(0)
    // no delete buttons in rows
    await expect(page.locator('button[aria-label="Delete"]')).toHaveCount(0)

    // deep link guarded server-side → back to /users
    await page.goto('/en/users/new')
    await expect(page).toHaveURL(/\/en\/users$/)

    // detail page also hides the actions
    const href = await page.getByRole('link', { name: 'E2E admin' }).first().getAttribute('href')
    await page.goto(href!)
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0)

    // API-level: the export route self-authorizes (proxy excludes /api)
    const response = await page.request.get('/api/export/users')
    expect(response.status()).toBe(403)
  })
})
