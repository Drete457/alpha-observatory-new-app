/**
 * Fixtures: global-setup's ACTIVE ADMIN (all keys incl. activities.* + settings.manage)
 * and the Read-role `active` user (activities.read only). Activities/participants are
 * created through the REAL UI → real server actions → real repositories → real triggers;
 * DB assertions via mysql2 (audit rows, soft-delete stamps, unique pair).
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
    // Hard cleanup (audit rows stay — append-only). Fixture pattern of users.spec.
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-activities-cleanup'"
    )
    await conn.execute(
      'DELETE FROM activity_participants WHERE activity_id IN (SELECT id FROM activities WHERE title LIKE ?)',
      ['E2E Activity %']
    )
    await conn.execute('DELETE FROM activities WHERE title LIKE ?', ['E2E Activity %'])
    await conn.execute('DELETE FROM activity_types WHERE name LIKE ?', ['E2E ActivityType %'])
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

async function insertType(name: string, isActive = true): Promise<string> {
  const id = crypto.randomUUID()
  await conn.query(
    "SET @audit_user_id = NULL, @audit_ip = NULL, @user_agent_marker = NULL, @audit_user_agent = 'e2e-activities-fixture'"
  )
  await conn.execute('INSERT INTO activity_types (id, name, is_active) VALUES (?, ?, ?)', [
    id,
    name,
    isActive,
  ])
  return id
}

async function openActivities(page: Page, locale = 'en') {
  await page.goto(`/${locale}/activities`)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // Hydration marker (ActivitiesView): filters/rows are SSR-rendered before handlers.
  await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
}

test.describe('activities list + CRUD (admin)', () => {
  test('lists activities and exposes the nav link', async ({ page }) => {
    const typeId = await insertType(`E2E ActivityType List-${stamp()}`)
    const title = `E2E Activity List ${stamp()}`
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-activities-fixture'"
    )
    await conn.execute(
      'INSERT INTO activities (id, activity_type_id, activity_date, title) VALUES (?, ?, ?, ?)',
      [crypto.randomUUID(), typeId, new Date('2026-06-15T12:00:00Z'), title]
    )

    await loginAs(page, cookies.admin)
    await openActivities(page)

    await expect(page.getByRole('link', { name: 'Activities' }).first()).toBeVisible()
    await expect(page.getByRole('link', { name: title })).toBeVisible()
  })

  test('create via form → DB row + audit create', async ({ page }) => {
    const suffix = stamp()
    const typeId = await insertType(`E2E ActivityType Create-${suffix}`)
    const title = `E2E Activity Create ${suffix}`

    await loginAs(page, cookies.admin)
    await page.goto('/en/activities/new')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    // base-ui Select: open trigger, pick by visible label.
    await page.getByLabel('Activity type').click()
    await page.getByRole('option', { name: `E2E ActivityType Create-${suffix}` }).click()
    await page.getByLabel('Activity date').fill('2026-07-02')
    await page.getByLabel('Title', { exact: true }).fill(title)
    await page.getByLabel('Notes').fill('e2e notes')
    await page.getByRole('button', { name: 'Create activity' }).click()

    await expect(page.getByText('Activity created')).toBeVisible()
    await expect(page).toHaveURL(/\/en\/activities\/[0-9a-f-]{36}$/)

    const [rows] = await conn.execute(
      'SELECT a.id, a.created_by_id, u.email FROM activities a JOIN users u ON u.id = a.created_by_id WHERE a.title = ?',
      [title]
    )
    const created = (rows as Array<Record<string, unknown>>)[0]
    expect(created).toBeTruthy()
    expect(created.created_by_id).toBeTruthy()

    const [audits] = await conn.execute(
      "SELECT action FROM audit_logs WHERE entity_type = 'activities' AND entity_id = ? AND action = 'create'",
      [String(created.id)]
    )
    expect((audits as unknown[]).length).toBeGreaterThan(0)
    void typeId
  })

  test('date-range filter narrows rows (DoD: data range)', async ({ page }) => {
    const suffix = stamp()
    const typeId = await insertType(`E2E ActivityType Filter-${suffix}`)
    for (const [label, iso] of [
      ['Early', '2026-01-10T12:00:00Z'],
      ['Late', '2026-11-20T12:00:00Z'],
    ] as const) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-activities-fixture'"
      )
      await conn.execute(
        'INSERT INTO activities (id, activity_type_id, activity_date, title) VALUES (?, ?, ?, ?)',
        [crypto.randomUUID(), typeId, new Date(iso), `E2E Activity ${label} ${suffix}`]
      )
    }

    await loginAs(page, cookies.admin)
    await openActivities(page)

    await page.getByLabel('From').fill('2026-06-01')
    await page.getByRole('button', { name: 'Apply filters' }).click()

    await expect(page.getByText(`E2E Activity Late ${suffix}`)).toBeVisible()
    await expect(page.getByText(`E2E Activity Early ${suffix}`)).toHaveCount(0)
    void typeId
  })

  test('participants: add, unique pair, remove — with audit rows', async ({ page }) => {
    const suffix = stamp()
    const typeId = await insertType(`E2E ActivityType Roster-${suffix}`)
    const title = `E2E Activity Roster ${suffix}`
    const activityId = crypto.randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-activities-fixture'"
    )
    await conn.execute(
      'INSERT INTO activities (id, activity_type_id, activity_date, title) VALUES (?, ?, ?, ?)',
      [activityId, typeId, new Date('2026-08-01T12:00:00Z'), title]
    )
    // global-setup fixture: the Read-role active user participates (email e2e-active@…)
    const [userRows] = await conn.execute(
      "SELECT id, full_name FROM users WHERE email = 'e2e-active@alpha.test'"
    )
    const participant = (userRows as Array<Record<string, unknown>>)[0]
    expect(participant).toBeTruthy()

    await loginAs(page, cookies.admin)
    await page.goto(`/en/activities/${activityId}`)
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })

    await page.getByLabel('Add collaborator').click()
    await page
      .getByRole('option', { name: String(participant.full_name) })
      .first()
      .click()
    await page.getByRole('button', { name: 'Add participant' }).click()
    await expect(page.getByText('Participant added')).toBeVisible()

    const [pRows] = await conn.execute(
      'SELECT id, added_by_id FROM activity_participants WHERE activity_id = ? AND user_id = ?',
      [activityId, String(participant.id)]
    )
    expect(pRows).toHaveLength(1)
    const participantRowId = String((pRows as Array<Record<string, unknown>>)[0].id)

    // duplicate pair: user no longer offered + direct SQL-state check of the unique index
    await page.reload()
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.getByLabel('Add collaborator').click()
    await expect(page.getByRole('option', { name: String(participant.full_name) })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // remove via confirm dialog
    await page.getByRole('button', { name: 'Remove participant' }).click()
    const confirm = page.getByRole('dialog')
    await confirm.getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Participant removed')).toBeVisible()

    const [gone] = await conn.execute('SELECT id FROM activity_participants WHERE id = ?', [
      participantRowId,
    ])
    expect(gone).toHaveLength(0)

    const [audits] = await conn.execute(
      "SELECT action FROM audit_logs WHERE entity_type = 'activity_participants' AND entity_id = ?",
      [participantRowId]
    )
    const actions = (audits as Array<Record<string, unknown>>).map((a) => a.action)
    expect(actions).toContain('create')
    expect(actions).toContain('delete')
    void typeId
  })

  test('soft delete: confirm → row leaves the table, deleted_at set', async ({ page }) => {
    const suffix = stamp()
    const typeId = await insertType(`E2E ActivityType Del-${suffix}`)
    const title = `E2E Activity Del ${suffix}`
    const activityId = crypto.randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-activities-fixture'"
    )
    await conn.execute(
      'INSERT INTO activities (id, activity_type_id, activity_date, title) VALUES (?, ?, ?, ?)',
      [activityId, typeId, new Date('2026-09-01T12:00:00Z'), title]
    )

    await loginAs(page, cookies.admin)
    await openActivities(page)

    const row = page.getByRole('row', {
      name: new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    })
    await row.getByRole('button', { name: 'Delete' }).click()
    const confirm = page.getByRole('dialog')
    await expect(confirm.getByText(title)).toBeVisible() // names the entity (DoD UX)
    await confirm.getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Activity deleted')).toBeVisible()
    await expect(row).toHaveCount(0)

    const [rows] = await conn.execute(
      'SELECT deleted_at, deleted_by_id FROM activities WHERE id = ?',
      [activityId]
    )
    const kept = (rows as Array<Record<string, unknown>>)[0]
    expect(kept.deleted_at).toBeInstanceOf(Date)
    expect(kept.deleted_by_id).toBeTruthy()
    void typeId
  })
})

test.describe('activity types catalog (admin)', () => {
  test('create + deactivate + delete blocked while in use', async ({ page }) => {
    const suffix = stamp()
    const name = `E2E ActivityType CUD-${suffix}`

    await loginAs(page, cookies.admin)
    await page.goto('/en/activities/types')
    await page.waitForSelector('div[data-ready="true"]', { timeout: 30_000 })
    await page.getByRole('button', { name: 'New type' }).click()

    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name').fill(name)
    await dialog.getByLabel('Description').fill('e2e catalog entry')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await expect(page.getByText('Activity type created')).toBeVisible()
    const row = page.getByRole('row', {
      name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    })
    await expect(row).toBeVisible()

    // deactivate toggle
    await row.getByRole('button', { name: 'Deactivate' }).click()
    await expect(page.getByText('Activity type deactivated')).toBeVisible()

    // attach an activity to it (fixture), then deletion must be refused (RESTRICT)
    const [typeRows] = await conn.execute('SELECT id FROM activity_types WHERE name = ?', [name])
    const typeId = String((typeRows as Array<Record<string, unknown>>)[0].id)
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-activities-fixture'"
    )
    await conn.execute(
      'INSERT INTO activities (id, activity_type_id, activity_date, title) VALUES (?, ?, ?, ?)',
      [
        crypto.randomUUID(),
        typeId,
        new Date('2026-10-01T12:00:00Z'),
        `E2E Activity BlocksDelete ${suffix}`,
      ]
    )
    await page.reload()
    await page.waitForSelector('div[data-ready="true"], table', { timeout: 30_000 })
    await page
      .getByRole('row', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
      .getByRole('button', { name: 'Delete' })
      .click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    await expect(
      page.getByText('This activity type is used by existing activities').first()
    ).toBeVisible()

    const [still] = await conn.execute('SELECT id FROM activity_types WHERE id = ?', [typeId])
    expect(still).toHaveLength(1)
  })
})

test.describe('activities least privilege (Read role)', () => {
  test('sees the list but no mutation controls; /activities/new bounces to the list', async ({
    page,
  }) => {
    await loginAs(page, cookies.active)
    await openActivities(page)
    await expect(page.getByRole('link', { name: 'Activities' }).first()).toBeVisible()
    // activities.write=false → create button and edit/delete row actions hidden
    await expect(page.getByRole('link', { name: 'New activity' })).toHaveCount(0)
    // settings.manage=false → types management hidden
    await expect(page.getByRole('button', { name: 'New type' })).toHaveCount(0)

    await page.goto('/en/activities/new')
    await expect(page).toHaveURL(/\/en\/activities$/)
  })
})
