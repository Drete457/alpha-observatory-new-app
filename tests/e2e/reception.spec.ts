/**
 * Fixtures: global-setup's ACTIVE ADMIN (reception.read + reception.write) and the
 * Read-role `active` user (reception.read only — no write). Entries are created through
 * the REAL UI → real server action → repository → trigger; DB assertions via mysql2.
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
    conn = await mysql.createConnection({
      uri: databaseUrl,
      multipleStatements: false,
      timezone: 'Z',
    })
  }
})

test.afterAll(async () => {
  if (conn) {
    // Hard cleanup (audit rows stay — append-only). Fixture pattern of activities.spec.
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-reception-cleanup'"
    )
    await conn.execute(
      "DELETE FROM reception_entries WHERE visitor_name LIKE 'E2E Visitor%' OR visitor_name LIKE 'E2E Reception%' OR notes LIKE 'e2e-reception%'"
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

function stamp() {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

async function insertEntry(opts: {
  visitorName?: string
  entryDate: string
  purpose?: string
  notes?: string
  userId?: string
}): Promise<string> {
  const id = crypto.randomUUID()
  await conn.query(
    "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-reception-fixture'"
  )
  await conn.execute(
    'INSERT INTO reception_entries (id, entry_date, user_id, visitor_name, purpose, notes) VALUES (?, ?, ?, ?, ?, ?)',
    [
      id,
      opts.entryDate.replace('T', ' ').replace('Z', ''),
      opts.userId ?? null,
      opts.visitorName ?? null,
      opts.purpose ?? null,
      opts.notes ?? null,
    ]
  )
  return id
}

async function openReception(page: Page, locale = 'en') {
  await page.goto(`/${locale}/reception`)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // Hydration marker (ReceptionView): filters/rows are SSR-rendered before handlers.
  await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
}

test.describe('reception log + quick entry (admin)', () => {
  test('lists entries and exposes the nav link + quick entry button', async ({ page }) => {
    const visitor = `E2E Reception List ${stamp()}`
    await insertEntry({ visitorName: visitor, entryDate: '2026-06-15T12:00:00Z' })

    await loginAs(page, cookies.admin)
    await openReception(page)

    await expect(page.getByRole('link', { name: 'Reception' }).first()).toBeVisible()
    await expect(page.getByRole('link', { name: 'Quick entry' })).toBeVisible()
    await expect(page.getByText(visitor).first()).toBeVisible()
  })

  test('create visitor entry via quick form → toast → DB row + audit create', async ({ page }) => {
    const suffix = stamp()
    const visitor = `E2E Visitor ${suffix}`

    await loginAs(page, cookies.admin)
    await page.goto('/en/reception/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    // entry_date pre-filled with "now" — overwrite deterministically (UTC convention).
    await page.getByLabel('Entry time').fill('2026-07-02T14:30')
    await page.getByLabel('Visitor name').fill(visitor)
    await page.getByLabel('Purpose').fill('e2e parcel delivery')
    await page.getByRole('button', { name: 'Record entry' }).click()

    await expect(page.getByText('Reception entry recorded')).toBeVisible()
    await expect(page).toHaveURL(/\/en\/reception$/)
    await expect(page.getByText(visitor).first()).toBeVisible()

    const [rows] = await conn.execute(
      `SELECT r.id, r.entry_date, r.user_id, r.created_by_id
         FROM reception_entries r WHERE r.visitor_name = ?`,
      [visitor]
    )
    const created = (rows as Array<Record<string, unknown>>)[0]
    expect(created).toBeTruthy()
    expect(created.user_id).toBeNull()
    expect(created.created_by_id).toBeTruthy()
    // timezone:'Z' roundtrip: stored wall time is exactly the picked one
    expect(new Date(String(created.entry_date)).toISOString()).toBe('2026-07-02T14:30:00.000Z')

    const [audits] = await conn.execute(
      "SELECT action FROM audit_logs WHERE entity_type = 'reception_entries' AND entity_id = ? AND action = 'create'",
      [String(created.id)]
    )
    expect((audits as unknown[]).length).toBeGreaterThan(0)
  })

  test('create registered-user entry via the picker (user link, visitor NULL)', async ({
    page,
  }) => {
    const suffix = stamp()
    const [userRows] = await conn.execute(
      "SELECT id, full_name FROM users WHERE email = 'e2e-active@alpha.test'"
    )
    const active = (userRows as Array<Record<string, unknown>>)[0]
    expect(active).toBeTruthy()

    await loginAs(page, cookies.admin)
    await page.goto('/en/reception/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    await page.getByLabel('Entry time').fill('2026-07-03T09:15')
    await page.getByLabel('Registered user').click()
    await page
      .getByRole('option', { name: String(active!.full_name) })
      .first()
      .click()
    await page.getByLabel('Notes').fill(`e2e-reception ${suffix}`)
    await page.getByRole('button', { name: 'Record entry' }).click()

    await expect(page.getByText('Reception entry recorded')).toBeVisible()

    const [rows] = await conn.execute(
      'SELECT id, user_id, visitor_name FROM reception_entries WHERE notes = ?',
      [`e2e-reception ${suffix}`]
    )
    const created = (rows as Array<Record<string, unknown>>)[0]
    expect(created).toBeTruthy()
    expect(String(created.user_id)).toBe(String(active!.id))
    expect(created.visitor_name).toBeNull()
  })

  test('both-blank identity is blocked with the contract message (no DB row)', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/en/reception/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    // Clear the pre-filled time, submit with no identity at all.
    await page.getByLabel('Entry time').fill('2026-07-04T10:00')
    await page.getByRole('button', { name: 'Record entry' }).click()

    await expect(
      page.getByRole('alert').filter({ hasText: 'user or visitor' }).first()
    ).toBeVisible()
    // The only shape a blocked submit could write: both identity columns NULL.
    const [rows] = await conn.execute(
      'SELECT id FROM reception_entries WHERE DATE(entry_date) = ? AND user_id IS NULL AND visitor_name IS NULL',
      ['2026-07-04']
    )
    expect(rows).toHaveLength(0)
  })

  test('date-range filter narrows rows (DoD: filtro por data)', async ({ page }) => {
    const suffix = stamp()
    await insertEntry({
      visitorName: `E2E Reception Early ${suffix}`,
      entryDate: '2026-01-10T12:00:00Z',
    })
    await insertEntry({
      visitorName: `E2E Reception Late ${suffix}`,
      entryDate: '2026-11-20T12:00:00Z',
    })

    await loginAs(page, cookies.admin)
    await openReception(page)

    await page.getByLabel('From').fill('2026-06-01')
    await page.getByRole('button', { name: 'Apply filters' }).click()

    await expect(page.getByText(`E2E Reception Late ${suffix}`).first()).toBeVisible()
    await expect(page.getByText(`E2E Reception Early ${suffix}`)).toHaveCount(0)
  })

  test('search by visitor name + detail card (read-only)', async ({ page }) => {
    const suffix = stamp()
    const visitor = `E2E Reception Detail ${suffix}`
    const id = await insertEntry({
      visitorName: visitor,
      entryDate: '2026-05-05T08:30:00Z',
      purpose: 'annual review',
      notes: 'e2e-reception-detail',
    })

    await loginAs(page, cookies.admin)
    await openReception(page)

    await page.getByLabel(/Search/).fill(visitor)
    await page.getByRole('button', { name: 'Apply filters' }).click()
    await expect(page.getByText(visitor).first()).toBeVisible()

    await page.goto(`/en/reception/${id}`)
    await expect(page.getByRole('heading', { name: visitor })).toBeVisible()
    await expect(page.getByText('annual review')).toBeVisible()
    await expect(page.getByText('Visitor').first()).toBeVisible() // kind badge
    // Read-only: no mutation controls anywhere (immutable entries, D5).
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  })
})

test.describe('reception least privilege (Read role)', () => {
  test('sees the log but no create affordance; /reception/new bounces to the list', async ({
    page,
  }) => {
    await loginAs(page, cookies.active) // Read role: reception.read only
    await openReception(page)
    await expect(page.getByRole('link', { name: 'Reception' }).first()).toBeVisible()
    // reception.write=false → Quick entry hidden
    await expect(page.getByRole('link', { name: 'Quick entry' })).toHaveCount(0)

    await page.goto('/en/reception/new')
    await expect(page).toHaveURL(/\/en\/reception$/)
  })
})
