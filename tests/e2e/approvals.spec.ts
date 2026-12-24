/**
 * Fixtures: global-setup's ACTIVE ADMIN (all approvals keys) + the Read-role `active`
 * user (no approvals.* keys) for the least-privilege checks. Pending rows are inserted
 * directly (fixture audit ctx NULL on the dedicated connection), then the UI drives the
 * real actions → real transactions → real triggers; DB assertions via mysql2.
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
    // Hard cleanup (audit rows stay — append-only). Dedicated connection: the SET
    // applies to the deletes below (fixture pattern of users.spec).
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-approvals-cleanup'"
    )
    await conn.execute("DELETE FROM users WHERE email LIKE 'e2e-approval-%@alpha.test'")
    await conn.execute(
      "DELETE FROM pending_registrations WHERE email LIKE 'e2e-approval-%@alpha.test'"
    )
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

function uniquePending(label: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  return {
    full_name: `E2E Approval ${label}`,
    email: `e2e-approval-${label.toLowerCase()}-${stamp}@alpha.test`,
  }
}

/** Direct pending insert (status pending, no proposed role → Read fallback expected). */
async function insertPending(fullName: string, email: string): Promise<string> {
  const id = crypto.randomUUID()
  await conn.query(
    "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-approvals-fixture'"
  )
  await conn.execute(
    'INSERT INTO pending_registrations (id, full_name, email, status) VALUES (?, ?, ?, ?)',
    [id, fullName, email, 'pending']
  )
  return id
}

async function openApprovals(page: Page, locale = 'en') {
  await page.goto(`/${locale}/approvals`)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // Hydration marker (ApprovalsView): FilterBar/row buttons are SSR-rendered first.
  await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
}

test.describe('approvals queue (admin)', () => {
  test('lists pending submissions and exposes the nav link', async ({ page }) => {
    const { full_name, email } = uniquePending('List')
    await insertPending(full_name, email)

    await loginAs(page, cookies.admin)
    await openApprovals(page)

    await expect(page.getByRole('link', { name: 'Approvals' }).first()).toBeVisible()
    await expect(page.getByText(full_name)).toBeVisible()

    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-approvals-fixture'"
    )
    await conn.execute(
      'INSERT INTO pending_registrations (id, full_name, email, status) VALUES (?, ?, ?, ?)',
      [
        crypto.randomUUID(),
        'E2E Approval NotPending',
        'e2e-approval-notpending@alpha.test',
        'approved',
      ]
    )
    await page.reload()
    await openApprovals(page)
    await expect(page.getByText('E2E Approval NotPending')).toHaveCount(0)
  })

  test('search filter narrows rows', async ({ page }) => {
    const { full_name } = uniquePending('Search')
    await insertPending(full_name, uniquePending('Search').email)

    await loginAs(page, cookies.admin)
    await openApprovals(page)

    await page.getByPlaceholder('Search by name or email').fill('E2E Approval Search')
    await page.getByRole('button', { name: 'Apply filters' }).click()
    await expect(page.getByText(full_name)).toBeVisible({ timeout: 15_000 })
  })

  test('approve: dialog → toast → active user + linked pending + audit', async ({ page }) => {
    const { full_name, email } = uniquePending('Approve')
    const id = await insertPending(full_name, email)

    await loginAs(page, cookies.admin)
    await openApprovals(page)

    const row = page.getByRole('row', {
      name: new RegExp(full_name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    })
    await row.getByRole('button', { name: 'Approve' }).click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Review notes (optional)').fill('e2e welcome')
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click()

    await expect(page.getByText('Registration approved')).toBeVisible()
    await expect(page.getByRole('row', { name: new RegExp(full_name) })).toHaveCount(0)

    // DB: users row active, Read-role fallback; pending linked
    const [usersRows] = await conn.execute(
      'SELECT u.status, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = ?',
      [email]
    )
    const promoted = (usersRows as Array<{ status: string; role: string }>)[0]
    expect(promoted).toBeTruthy()
    expect(promoted.status).toBe('active')
    expect(promoted.role).toBe('Read')

    const [pendings] = await conn.execute(
      'SELECT status, review_notes, promoted_to_user_id, reviewed_by_id FROM pending_registrations WHERE id = ?',
      [id]
    )
    const pending = (pendings as Array<Record<string, unknown>>)[0]
    expect(pending.status).toBe('approved')
    expect(pending.review_notes).toBe('e2e welcome')
    expect(pending.promoted_to_user_id).toBeTruthy()
    expect(pending.reviewed_by_id).toBeTruthy()

    const [audits] = await conn.execute(
      "SELECT action FROM audit_logs WHERE entity_type = 'pending_registrations' AND entity_id = ? AND action = 'approve'",
      [id]
    )
    expect((audits as unknown[]).length).toBeGreaterThan(0)
  })

  test('reject: blank reason blocked client-side; with reason → rejected + audit, no user', async ({
    page,
  }) => {
    const { full_name, email } = uniquePending('Reject')
    const id = await insertPending(full_name, email)

    await loginAs(page, cookies.admin)
    await openApprovals(page)

    const row = page.getByRole('row', { name: new RegExp(full_name) })
    await row.getByRole('button', { name: 'Reject' }).click()

    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('Rejection reason is required')

    await dialog.getByLabel('Rejection reason (required)').fill('e2e no fit')
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(page.getByText('Registration rejected')).toBeVisible()

    const [pendings] = await conn.execute(
      'SELECT status, review_notes, promoted_to_user_id FROM pending_registrations WHERE id = ?',
      [id]
    )
    const pending = (pendings as Array<Record<string, unknown>>)[0]
    expect(pending.status).toBe('rejected')
    expect(pending.review_notes).toBe('e2e no fit')
    expect(pending.promoted_to_user_id).toBeNull()

    const [users] = await conn.execute('SELECT id FROM users WHERE email = ?', [email])
    expect(users).toHaveLength(0)

    const [audits] = await conn.execute(
      "SELECT action FROM audit_logs WHERE entity_type = 'pending_registrations' AND entity_id = ? AND action = 'reject'",
      [id]
    )
    expect((audits as unknown[]).length).toBeGreaterThan(0)
  })

  test('detail route renders the submission card', async ({ page }) => {
    const { full_name, email } = uniquePending('Detail')
    const id = await insertPending(full_name, email)

    await loginAs(page, cookies.admin)
    await page.goto(`/en/approvals/${id}`)
    await expect(page.getByRole('heading', { name: full_name })).toBeVisible()
    await expect(page.getByText(email)).toBeVisible()
  })
})

test.describe('approvals least privilege (Read role)', () => {
  test('no Approvals nav link and /approvals bounces to the dashboard', async ({ page }) => {
    await loginAs(page, cookies.active)
    await page.goto('/en/dashboard')
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Approvals' })).toHaveCount(0)

    await page.goto('/en/approvals')
    await expect(page).toHaveURL(/\/en\/dashboard$/)
  })
})
