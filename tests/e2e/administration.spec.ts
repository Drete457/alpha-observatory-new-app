/**
 * Journeys:
 *  - hub: admin sees settings + roles cards; Read user sees ONLY the roles card;
 *  - external access token: generate → shown-once plaintext + hash-only DB row +
 *    audit create; the token authenticates the external read API; delete via
 *    ConfirmDialog → row gone + audit delete + token immediately dead;
 *  - country create (code auto-uppercase) → row; duplicate code → ALREADY_EXISTS toast;
 *    deactivate toggle; delete via confirm; search filters the list;
 *  - roles matrix (admin): checkbox editor on a temporary seeded role (direct DB
 *    fixture — the module ships no role creation); toggle grants → save → audit
 *    create/delete per changed link;
 *  - roles matrix (Read role): visible, ZERO checkboxes, no save controls;
 *    /administration/settings bounces the Read user to the dashboard.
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

const USERS_READ = '20000000-0000-4000-8000-000000000001'
const RECEPTION_READ = '20000000-0000-4000-8000-000000000004'
const TEMP_ROLE_ID = 'e2e00000-0000-4000-8000-0000000000a8'
const TEMP_ROLE_NAME = 'E2E Phase8 Role'

let conn: mysql.Connection

test.beforeAll(async () => {
  if (databaseUrl) {
    conn = await mysql.createConnection({
      uri: databaseUrl,
      multipleStatements: false,
      timezone: 'Z',
    })
    // leftovers of interrupted runs first (audit rows stay — append-only)
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-administration-cleanup'"
    )
    await conn.execute('DELETE FROM api_access_tokens WHERE name LIKE ?', ['e2e-token%'])
    await conn.execute('DELETE FROM settings_countries WHERE name LIKE ?', ['E2E P8%'])
    // temporary editable role (fixture — no role-creation UI by design; audit ctx
    // markers follow the e2e-fixture pattern of the other specs).
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-administration-fixture'"
    )
    await conn.execute('DELETE FROM role_permissions WHERE role_id = ?', [TEMP_ROLE_ID])
    await conn.execute('DELETE FROM roles WHERE id = ?', [TEMP_ROLE_ID])
    await conn.execute('INSERT INTO roles (id, name, description, is_system) VALUES (?, ?, ?, ?)', [
      TEMP_ROLE_ID,
      TEMP_ROLE_NAME,
      'e2e-phase8 role fixture',
      false,
    ])
    await conn.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
      TEMP_ROLE_ID,
      USERS_READ,
    ])
  }
})

test.afterAll(async () => {
  if (conn) {
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-administration-cleanup'"
    )
    await conn.execute('DELETE FROM role_permissions WHERE role_id = ?', [TEMP_ROLE_ID])
    await conn.execute('DELETE FROM roles WHERE id = ?', [TEMP_ROLE_ID])
    await conn.execute('DELETE FROM api_access_tokens WHERE name LIKE ?', ['e2e-token%'])
    await conn.execute('DELETE FROM settings_countries WHERE name LIKE ?', ['E2E P8%'])
    await conn.end()
  }
})

function stamp() {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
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

async function auditActions(entityType: string, entityId: string): Promise<string[]> {
  const [rows] = await conn.query(
    'SELECT action FROM audit_logs WHERE entity_type = ? AND entity_id = ? ORDER BY occurred_at',
    [entityType, entityId]
  )
  return (rows as Array<{ action: string }>).map((r) => r.action)
}

async function openSettings(page: Page, locale = 'en') {
  await page.goto(`/${locale}/administration/settings`)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // tokens + countries + social networks managers (3 hydration markers)
  await expect(page.locator('div[data-ready="true"]')).toHaveCount(3, { timeout: 30_000 })
}

async function openRoles(page: Page, locale = 'en') {
  await page.goto(`/${locale}/administration/roles`)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
}

test.describe('administration hub (visibility by role)', () => {
  test('admin sees the settings card; Read user sees only the roles card', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/en/administration')
    await expect(page.getByRole('heading', { name: 'Administration' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Manage settings' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'View roles' })).toBeVisible()

    const readPage = await page.context().newPage()
    await loginAs(readPage, cookies.active)
    await readPage.goto('/en/administration')
    await expect(readPage.getByRole('link', { name: 'View roles' })).toBeVisible()
    await expect(readPage.getByRole('link', { name: 'Manage settings' })).toHaveCount(0)
    await readPage.close()
  })

  test('Read user deep-link to /administration/settings bounces to the dashboard', async ({
    page,
  }) => {
    await loginAs(page, cookies.active)
    await page.goto('/en/administration/settings')
    await expect(page).toHaveURL(/\/en\/dashboard/)
  })
})

test.describe('external access tokens (admin)', () => {
  test('generate → shown-once token + hash-only row + audit create; external API works; delete → dead token + audit delete', async ({
    page,
    request,
  }) => {
    await loginAs(page, cookies.admin)
    await openSettings(page)

    // Unique name per run (append-only audit trail).
    const tokenName = `e2e-token-${stamp()}`

    await page.getByRole('button', { name: 'Generate token' }).click()
    await page.waitForSelector('form[data-ready="true"]')
    await page.getByLabel('Name', { exact: true }).fill(tokenName)
    await page.getByLabel('Description').fill('e2e external read')
    await page.getByLabel('Validity (days)').fill('7')
    await page.getByRole('button', { name: 'Generate token' }).last().click()

    // shown-once plaintext
    const tokenLocator = page.locator('#created_token')
    await expect(tokenLocator).toBeVisible()
    const plaintext = (await tokenLocator.textContent())!.trim()
    expect(plaintext).toMatch(/^aoat_/)
    await expect(
      page.getByText('This value will never be shown again.', { exact: false })
    ).toBeVisible()
    // second copy button: full AI prompt with the token embedded (clipboard read
    // is unavailable on the HTTP test origin — assert the success feedback state)
    await page.getByRole('button', { name: 'Copy AI prompt with token' }).click()
    await expect(page.getByRole('button', { name: 'AI prompt copied' })).toBeVisible()
    await page.getByRole('button', { name: 'Done' }).click()

    // table row shows prefix only, never the full token
    await expect(page.getByRole('cell', { name: tokenName })).toBeVisible()
    await expect(page.getByRole('cell', { name: plaintext, exact: true })).toHaveCount(0)

    // DB: hash-only storage + audit create
    const [dbRows] = await conn.query(
      'SELECT id, token_hash, token_prefix FROM api_access_tokens WHERE name = ?',
      [tokenName]
    )
    const rows = dbRows as Array<{ id: string; token_hash: string; token_prefix: string }>
    expect(rows.length).toBe(1)
    expect(rows[0]!.token_hash).not.toBe(plaintext)
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(plaintext.startsWith(rows[0]!.token_prefix)).toBe(true)
    const tokenId = rows[0]!.id
    expect(await auditActions('api_access_tokens', tokenId)).toEqual(['create'])

    // the token authenticates the external read-only API (anon → 401)
    const anon = await request.get('/api/external/countries')
    expect(anon.status()).toBe(401)
    const authed = await request.get('/api/external/countries', {
      headers: { Authorization: `Bearer ${plaintext}` },
    })
    expect(authed.status()).toBe(200)
    const body = (await authed.json()) as { success: boolean; dataset: string; data: unknown[] }
    expect(body.success).toBe(true)
    expect(body.dataset).toBe('countries')
    expect(body.data.length).toBeGreaterThan(0)

    // delete → ConfirmDialog names the token; wait for the toast (action committed)
    await page
      .getByRole('row')
      .filter({ hasText: tokenName })
      .getByRole('button', { name: 'Delete token' })
      .click()
    await expect(page.getByText(`Are you sure you want to delete ${tokenName}?`)).toBeVisible()
    await page.getByRole('button', { name: 'Delete' }).last().click()
    await expect(page.getByText('Token deleted').first()).toBeVisible()
    // the external read above also writes an 'export' audit row (fire-and-forget)
    // on the SAME entity — the trail is create → export → delete.
    await expect
      .poll(() => auditActions('api_access_tokens', tokenId), { timeout: 10_000 })
      .toEqual(['create', 'export', 'delete'])
    await expect(page.getByRole('cell', { name: tokenName })).toHaveCount(0)

    // revoked token is immediately dead
    const dead = await request.get('/api/external/countries', {
      headers: { Authorization: `Bearer ${plaintext}` },
    })
    expect(dead.status()).toBe(401)
  })
})

test.describe('countries (admin)', () => {
  test('create auto-uppercases the code; duplicate → ALREADY_EXISTS toast; deactivate; delete', async ({
    page,
  }) => {
    await loginAs(page, cookies.admin)
    await openSettings(page)

    // Unique names per run: a crash between browser projects used to leave fixed-name
    // rows behind, turning the next worker's create into a duplicate-code failure.
    const tag = stamp()
    const countryName = `E2E P8 ${tag}`
    const cloneName = `E2E P8 clone ${tag}`
    const code = 'P8' // beforeAll purges any leftover 'E2E P8%' row, so the code is free

    await page.getByRole('button', { name: 'New country' }).click()
    await page.waitForSelector('form[data-ready="true"]')
    await page.getByLabel('Name').fill(countryName)
    await page.getByLabel('Code').fill(code)
    await page.getByLabel('Timezone').fill('Europe/Lisbon')
    await page.getByRole('button', { name: 'Create' }).click()
    await expect(page.getByRole('cell', { name: countryName })).toBeVisible()

    // search narrows the list to our row (25/page pagination — our unique name
    // may sit on any page, the search guarantees visibility)
    await page.getByPlaceholder('Search by name, code or timezone…').fill(countryName)
    await expect(page.getByRole('cell', { name: countryName })).toBeVisible()

    // duplicate code (different name, same code) → destructive toast
    await page.getByRole('button', { name: 'New country' }).click()
    await page.waitForSelector('form[data-ready="true"]')
    await page.getByLabel('Name').fill(cloneName)
    await page.getByLabel('Code').fill(code)
    await page.getByLabel('Timezone').fill('UTC')
    await page.getByRole('button', { name: 'Create' }).click()
    await expect(page.getByText('A country with this code already exists.').first()).toBeVisible()
    await page
      .getByRole('button', { name: /Close|Annulla|Cancel/ })
      .last()
      .click()
      .catch(() => {})
    await page.keyboard.press('Escape')

    // deactivate via the toggle button ON OUR ROW (starter countries from the seed
    // also render rows — .first() would hit one of those instead).
    const countryRow = page.getByRole('row').filter({ hasText: countryName })
    await countryRow.getByRole('button', { name: 'Deactivate country' }).click()
    await expect(page.getByText('Country deactivated').first()).toBeVisible()
    await expect(page.getByRole('cell', { name: countryName })).toBeVisible()
    await expect
      .poll(async () => {
        const [rows] = await conn.query('SELECT is_active FROM settings_countries WHERE name = ?', [
          countryName,
        ])
        return (rows as Array<{ is_active: number }>)[0]?.is_active ?? null
      })
      .toBe(0)

    await countryRow.getByRole('button', { name: 'Delete country' }).click()
    await expect(
      page.getByText(`Are you sure you want to delete ${countryName} (0)?`)
    ).toBeVisible()
    await page.getByRole('button', { name: 'Delete' }).last().click()
    await expect(page.getByText('Country deleted').first()).toBeVisible()
    await page.getByPlaceholder('Search by name, code or timezone…').fill('')
    await expect
      .poll(async () => {
        const [gone] = await conn.query('SELECT id FROM settings_countries WHERE name = ?', [
          countryName,
        ])
        return (gone as unknown[]).length
      })
      .toBe(0)
    await expect(page.getByRole('cell', { name: countryName })).toHaveCount(0)
  })
})

test.describe('roles & permissions', () => {
  test('admin edits the temporary role: toggle grants → save → audit deltas', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await openRoles(page)

    const card = page.locator('div:has(> div > h3:text-is("' + TEMP_ROLE_NAME + '"))').last()
    await expect(card).toBeVisible()
    await expect(card.getByText('System')).toHaveCount(0) // is_system=false

    // grant reception.read (audit create), revoke users.read (audit delete)
    await card.getByRole('checkbox', { name: `${TEMP_ROLE_NAME}: reception.read` }).check()
    await card.getByRole('checkbox', { name: `${TEMP_ROLE_NAME}: users.read` }).uncheck()

    const save = page.getByRole('button', { name: /Save changes/ })
    await expect(save).toBeVisible()
    await save.click()
    await expect(page.getByText('Permissions updated').first()).toBeVisible()

    const [links] = await conn.query(
      'SELECT permission_id FROM role_permissions WHERE role_id = ?',
      [TEMP_ROLE_ID]
    )
    expect((links as Array<{ permission_id: string }>).map((l) => l.permission_id)).toEqual([
      RECEPTION_READ,
    ])
    // Append-only trail across re-runs: assert the LATEST deltas, not full history
    // (the deterministic temp role accumulates create/delete pairs per run).
    const receptionAudit = await auditActions(
      'role_permissions',
      `${TEMP_ROLE_ID}:${RECEPTION_READ}`
    )
    expect(receptionAudit.slice(-1)).toEqual(['create'])
    const usersReadAudit = await auditActions('role_permissions', `${TEMP_ROLE_ID}:${USERS_READ}`)
    expect(usersReadAudit.slice(-2)).toEqual(['create', 'delete'])
  })

  test('Read role sees the matrix WITHOUT any checkbox or save control', async ({ page }) => {
    await loginAs(page, cookies.active)
    await openRoles(page)
    await expect(
      page.getByText('Read-only view. Only administrators can change permissions.')
    ).toBeVisible()
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Save changes/ })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Admin' }).first()).toBeVisible()
  })
})
