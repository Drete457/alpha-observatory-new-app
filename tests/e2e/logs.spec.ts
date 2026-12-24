import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID as uuidV4 } from 'node:crypto'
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

/** global-setup's deterministic admin fixture id (FIXTURE_IDS.admin). */
const ADMIN_ID = 'e2e00000-0000-4000-8000-000000000005'

let conn: mysql.Connection

function stamp() {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

test.beforeAll(async () => {
  if (databaseUrl) {
    conn = await mysql.createConnection({
      uri: databaseUrl,
      multipleStatements: false,
      timezone: 'Z',
    })
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-logs-cleanup'"
    )
    await conn.execute('DELETE FROM users WHERE email LIKE ?', ['%zzp9%'])
  }
})

test.afterAll(async () => {
  if (conn) {
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-logs-cleanup'"
    )
    await conn.execute('DELETE FROM users WHERE email LIKE ?', ['%zzp9%'])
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

async function openLogs(page: Page, locale = 'en') {
  await page.goto(`/${locale}/logs`)
  await expect(page.getByRole('heading', { name: 'Audit logs' })).toBeVisible()
  await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
}

async function selectOption(page: Page, fieldId: string, option: string) {
  await page.locator(`#${fieldId}`).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test.describe('logs visibility', () => {
  test('admin sees the nav link and the table; Read user is bounced from the deep link', async ({
    page,
  }) => {
    await loginAs(page, cookies.admin)
    await openLogs(page)
    await expect(page.getByRole('link', { name: 'Audit logs' })).toBeVisible()
    // Seed audit history (users/roles fixtures, logins) makes the first page non-empty.
    await expect(page.getByRole('row').first()).toBeVisible()
    await expect(page.getByText('No data')).toHaveCount(0)

    const readPage = await page.context().newPage()
    await loginAs(readPage, cookies.active)
    await readPage.goto('/en/logs')
    await expect(readPage).toHaveURL(/\/en\/dashboard/)
    await expect(readPage.getByRole('link', { name: 'Audit logs' })).toHaveCount(0)
    await readPage.close()
  })
})

test.describe('audit trail journey (admin)', () => {
  test('filtered row → payload dialog with masked email, raw PII never rendered', async ({
    page,
  }) => {
    // 1) Deterministic audit event: users INSERT through the real trigger path with the
    // admin as the pinned actor (integration-harness pattern; the ONLY way a spec can
    // fabricate a trigger row without driving another module's UI).
    const tag = stamp()
    const rawEmail = `zzp9-${tag}@alpha.test`
    const userId = uuidV4()
    await conn.query('SET @audit_user_id = ?, @audit_ip = NULL, @audit_user_agent = ?', [
      ADMIN_ID,
      'e2e-logs-fixture',
    ])
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [userId, `E2E P9 Target ${tag}`, rawEmail, '10000000-0000-4000-8000-000000000003', 'active']
    )
    const [trail] = await conn.query(
      'SELECT action FROM audit_logs WHERE entity_type = ? AND entity_id = ?',
      ['users', userId]
    )
    expect((trail as Array<{ action: string }>).map((r) => r.action)).toEqual(['create'])

    await loginAs(page, cookies.admin)
    await openLogs(page)
    await selectOption(page, 'filter_action', 'Create')
    await selectOption(page, 'filter_user', 'E2E admin')
    await selectOption(page, 'filter_entity', 'users')
    await page.locator('#filter_date_from').fill(new Date().toISOString().slice(0, 10))
    await page.getByRole('button', { name: 'Apply filters' }).click()

    const firstRow = page.locator('tbody tr').first()
    await expect(firstRow.getByText('Create').first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Clear' })).toBeVisible()

    await firstRow.getByRole('button').first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: 'Audit entry' })).toBeVisible()
    // create snapshot: previous_data = null (first pre), full row in new_data (second).
    await expect(dialog.locator('pre').nth(1)).toContainText(userId)
    await expect(dialog.getByText('z***@alpha.test')).toBeVisible()
    await expect(dialog.getByText(rawEmail)).toHaveCount(0)
    await expect(dialog.getByText('Sensitive values (e.g. emails) are masked')).toBeVisible()
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()

    // 4) The dialog payload for the target row carries previous_data null + new_data
    // snapshot; verify via DB the raw trail keeps the address (masking is display-side,
    // the append-only record stays complete — spec D3).
    const [raw] = await conn.query(
      'SELECT CAST(new_data AS CHAR) AS new_data FROM audit_logs WHERE entity_type = ? AND entity_id = ?',
      ['users', userId]
    )
    expect(String((raw as Array<{ new_data: string }>)[0]!.new_data)).toContain(rawEmail)
  })

  test('pagination shows the page number and an explicit last-page marker', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await openLogs(page)
    // Page 1 of a large audit history: indicator visible, Next enabled, no last marker.
    // exact:true — the dev-tools "Open Next.js Dev Tools" button also matches /Next/.
    await expect(page.getByText('Page 1', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
    await expect(page.getByText('Last page')).toHaveCount(0)

    // Walk forward one page: the indicator follows the cursor stack.
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.getByText('Page 2', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Previous', exact: true }).click()
    await expect(page.getByText('Page 1', { exact: true })).toBeVisible()

    // A filter matching exactly one audit row → single page → explicit "Last page".
    // The actor is the fixture ADMIN (inserted by global-setup BEFORE this worker's
    // page load, so the server-rendered actor options already include "E2E admin");
    // a same-test INSERT would race the cached options query. Its newest audit row
    // is this fixture create — pin the date window to its UTC day.
    const tag = stamp()
    const userId = uuidV4()
    await conn.query('SET @audit_user_id = ?, @audit_ip = NULL, @audit_user_agent = ?', [
      ADMIN_ID,
      'e2e-logs-pagination',
    ])
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [
        userId,
        `E2E P9 Page ${tag}`,
        `zzp9-page-${tag}@alpha.test`,
        '10000000-0000-4000-8000-000000000003',
        'active',
      ]
    )
    try {
      const [tsRows] = await conn.execute(
        "SELECT DATE_FORMAT(occurred_at, '%Y-%m-%d') AS d FROM audit_logs WHERE entity_type = 'users' AND entity_id = ? AND action = 'create'",
        [userId]
      )
      const day = (tsRows as Array<{ d: string }>)[0]!.d
      await selectOption(page, 'filter_action', 'Create')
      await selectOption(page, 'filter_entity', 'users')
      await selectOption(page, 'filter_user', 'E2E admin')
      await page.locator('#filter_date_from').fill(day)
      await page.locator('#filter_date_to').fill(day)
      await page.getByRole('button', { name: 'Apply filters' }).click()
      await expect(page.locator('tbody tr')).toHaveCount(1)
      await expect(page.getByText('Page 1', { exact: true })).toBeVisible()
      await expect(page.getByText('Last page')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    } finally {
      await conn.query('SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = ?', [
        'e2e-logs-cleanup',
      ])
      await conn.execute('DELETE FROM users WHERE id = ?', [userId])
    }
  })
})
