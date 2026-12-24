/**
 * Page-by-page / function-by-function manual-QA walkthrough against a live server.
 * Login is bypassed by minting the SAME Auth.js JWT cookie the E2E global setup uses
 * (no auth code is modified; RBAC/status enforcement stays fully live). All data
 * created here is tagged WT-* and hard-deleted afterwards; audit rows stay (immutable).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { encode } from 'next-auth/jwt'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'

for (const file of ['.env.local', '.env']) {
  const p = path.join(process.cwd(), file)
  if (existsSync(p)) dotenv.config({ path: p })
}
const databaseUrl = process.env.DATABASE_URL
const authSecret = process.env.AUTH_SECRET
if (!databaseUrl || !authSecret) throw new Error('walkthrough: DATABASE_URL + AUTH_SECRET required')
const BASE = process.env.BASE_URL ?? 'http://localhost:3002'

const OUT_DIR = path.join(process.cwd(), 'testdata', 'walkthrough')
const ADMIN_ID = 'e2e00000-0000-4000-8000-000000000005'
const ACTIVE_ID = 'e2e00000-0000-4000-8000-000000000001'
const INACTIVE_ID = 'e2e00000-0000-4000-8000-000000000002'
const SUSPENDED_ID = 'e2e00000-0000-4000-8000-000000000003'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const SEEDED_TYPE = 'Contact session'

let conn: mysql.Connection
let adminToken: string
let readToken: string
let inactiveToken: string
let suspendedToken: string
let shotIndex = 0
const consoleErrors: string[] = []

function stamp(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

async function setCtx(marker: string): Promise<void> {
  await conn.query('SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = ?', [marker])
}

async function mint(id: string, email: string, name: string): Promise<string> {
  return encode({
    salt: 'authjs.session-token',
    secret: authSecret!,
    // session_version matches the fixtures' DB default (revocation contract).
    token: { id, email, name, session_version: 1 },
  })
}

async function loginAs(page: Page, token: string): Promise<void> {
  const url = new URL(BASE)
  await page.context().addCookies([
    {
      name: 'authjs.session-token',
      value: token,
      domain: url.hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
}

async function shot(page: Page, name: string): Promise<void> {
  shotIndex += 1
  await page.screenshot({
    path: path.join(OUT_DIR, `${String(shotIndex).padStart(2, '0')}-${name}.png`),
    fullPage: true,
  })
}

function watchConsole(page: Page): void {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      // Turnstile widget cannot reach Cloudflare with placeholder keys — expected in QA.
      if (/turnstile|cloudflare|challenges/i.test(text)) return
      consoleErrors.push(`[${page.url()}] ${text}`)
    }
  })
  page.on('pageerror', (err) => consoleErrors.push(`[${page.url()}] PAGEERROR ${err.message}`))
}

// Auth.js trustHost derives request.url from AUTH_URL (the LAN :3000 origin), so
// every proxy redirect Location points there. Rewrite redirect Locations back to
// the QA origin — the app logic under test is unchanged.
test.beforeEach(async ({ page }) => {
  await page.route('**/*', async (route) => {
    // Any request that escaped to the canonical origin (client-side RSC navigations
    // build URLs from AUTH_URL) is re-aimed at the QA origin.
    const url = route.request().url()
    const canonical = process.env.AUTH_URL ?? 'http://localhost:3000'
    if (url.startsWith(canonical)) {
      await route.continue({ url: url.replace(canonical, BASE) })
      return
    }
    const response = await route.fetch({ maxRedirects: 0 })
    const location = response.headers()['location']
    if (location) {
      const rewritten = location.replace(/^http:\/\/[^/]+/, BASE)
      if (rewritten !== location) {
        await route.fulfill({
          status: response.status(),
          headers: { ...response.headers(), location: rewritten },
          body: await response.body().catch(() => Buffer.alloc(0)),
        })
        return
      }
    }
    await route.fulfill({ response })
  })
})

async function goto(page: Page, url: string): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await page.goto(url)
      return
    } catch (error) {
      lastError = error
      const text = String(error)
      if (!text.includes('ERR_CONNECTION_REFUSED') && !text.includes('chrome-error')) throw error
      await page.waitForTimeout(2000)
    }
  }
  throw lastError
}

async function openReady(page: Page, url: string): Promise<void> {
  await goto(page, url)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 60_000 })
  await page.waitForSelector('[data-ready="true"]', { timeout: 60_000 })
}

async function selectOption(page: Page, fieldId: string, option: string): Promise<void> {
  await page.locator(`#${fieldId}`).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

function pngBuffer(size = 512): Buffer {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([magic, Buffer.alloc(Math.max(0, size - magic.length), 0x01)])
}

test.beforeAll(async () => {
  mkdirSync(OUT_DIR, { recursive: true })
  conn = await mysql.createConnection({
    uri: databaseUrl!,
    multipleStatements: false,
    timezone: 'Z',
  })
  await setCtx('wt-fixture')
  const fixtures: Array<[string, string, string, string, string]> = [
    [ACTIVE_ID, 'e2e-active@alpha.test', 'active', READ_ROLE, 'E2E active'],
    [INACTIVE_ID, 'e2e-inactive@alpha.test', 'inactive', READ_ROLE, 'E2E inactive'],
    [SUSPENDED_ID, 'e2e-suspended@alpha.test', 'suspended', READ_ROLE, 'E2E suspended'],
    [ADMIN_ID, 'e2e-admin@alpha.test', 'active', ADMIN_ROLE, 'E2E admin'],
  ]
  for (const [id] of fixtures) {
    await setCtx('wt-fixture')
    await conn.execute('DELETE FROM accounts WHERE user_id = ?', [id])
    await conn.execute('DELETE FROM users WHERE id = ?', [id])
  }
  for (const [id, email, status, roleId, name] of fixtures) {
    await setCtx('wt-fixture')
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, name, email, roleId, status]
    )
  }
  adminToken = await mint(ADMIN_ID, 'e2e-admin@alpha.test', 'E2E admin')
  readToken = await mint(ACTIVE_ID, 'e2e-active@alpha.test', 'E2E active')
  inactiveToken = await mint(INACTIVE_ID, 'e2e-inactive@alpha.test', 'E2E inactive')
  suspendedToken = await mint(SUSPENDED_ID, 'e2e-suspended@alpha.test', 'E2E suspended')
})

test.afterAll(async () => {
  if (conn) {
    await setCtx('wt-cleanup')
    await conn.execute(
      'DELETE FROM activity_participants WHERE activity_id IN (SELECT id FROM activities WHERE title LIKE ?)',
      ['WT-Activity%']
    )
    await conn.execute('DELETE FROM activities WHERE title LIKE ?', ['WT-Activity%'])
    await conn.execute('DELETE FROM reception_entries WHERE notes LIKE ?', ['wt-reception%'])
    await conn.execute("DELETE FROM users WHERE email LIKE 'wt-%@alpha.test'")
    await conn.execute("DELETE FROM pending_registrations WHERE email LIKE 'wt-%@alpha.test'")
    await conn.execute("DELETE FROM settings_generic WHERE id LIKE 'wt-%'")
    await conn.execute("DELETE FROM settings_countries WHERE name LIKE 'WT-%'")
    await conn.end()
  }
  writeFileSync(
    path.join(OUT_DIR, 'report.json'),
    JSON.stringify({ consoleErrors, finishedAt: new Date().toISOString() }, null, 2),
    'utf-8'
  )
})

test('01 public pages: root redirect, login, registration form, i18n, 404', async ({ page }) => {
  watchConsole(page)
  await goto(page, '/')
  await expect(page).toHaveURL(/\/en\/login$/)
  await expect(page.getByRole('button', { name: /Google/i })).toBeVisible()
  await shot(page, 'login')

  await goto(page, '/en/registration')
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await expect(page.getByLabel('Full name')).toBeVisible()
  await shot(page, 'registration')

  await goto(page, '/it/login')
  await expect(page.getByRole('button', { name: /Google/i })).toBeVisible()
  await goto(page, '/es/login')
  await expect(page.getByRole('button', { name: /Google/i })).toBeVisible()

  // Unknown paths are tier-3: anonymous visitors are bounced to login by the guard
  // (by design). The 404 page itself renders for an authenticated session.
  const anon = await page.request.get(`${BASE}/en/definitely-not-a-page`, { maxRedirects: 0 })
  expect(anon.status()).toBe(307)
  await loginAs(page, adminToken)
  const missing = await page.request.get(`${BASE}/en/definitely-not-a-page`, { maxRedirects: 0 })
  expect(missing.status()).toBe(404)
  expect(await missing.text()).toContain('404')
  await page.context().clearCookies()
})

test('02 auth tiers: unauthenticated bounce, inactive, suspended', async ({ page }) => {
  watchConsole(page)
  await goto(page, '/en/dashboard')
  await expect(page).toHaveURL(/\/en\/login$/)

  await loginAs(page, inactiveToken)
  await goto(page, '/en/users')
  await expect(page).toHaveURL(/\/en\/pending-approval$/)
  await shot(page, 'pending-approval')

  await loginAs(page, suspendedToken)
  await goto(page, '/en/dashboard')
  await expect(page).toHaveURL(/\/en\/suspended$/)
  await shot(page, 'suspended')

  await page.context().clearCookies()
})

test('03 dashboard + shell: nav links, locale switch, account menu', async ({ page }) => {
  watchConsole(page)
  await loginAs(page, adminToken)
  await goto(page, '/en/dashboard')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 60_000 })

  // Admin overview: stats, online (self heartbeat), health — admin-only section.
  const overview = page.getByRole('region', { name: 'Admin overview' })
  await expect(overview).toBeVisible()
  await expect(overview.getByText('Registered users', { exact: true })).toBeVisible()
  await expect(overview.getByText('Pending registrations', { exact: true })).toBeVisible()
  await expect(overview.getByText('Activities (all time)', { exact: true })).toBeVisible()
  await expect(overview.getByText('Online now')).toBeVisible()
  await expect(overview.getByText('E2E admin', { exact: true })).toBeVisible()
  await expect(overview.getByText('Application health')).toBeVisible()
  await expect(overview.getByText('Healthy', { exact: true })).toBeVisible()
  const sidebar = page.getByRole('complementary')
  for (const label of [
    'Users',
    'Approvals',
    'Activities',
    'Reception',
    'Administration',
    'Audit logs',
    'Profile',
  ]) {
    await expect(sidebar.getByRole('link', { name: label })).toBeVisible()
  }
  await shot(page, 'dashboard')

  // Locale switcher (base-ui Select combobox) → it, then back to en.
  await page.getByRole('combobox', { name: 'Change language' }).first().click()
  await page.getByRole('option', { name: 'Italiano' }).click()
  await expect(page).toHaveURL(/\/it\/dashboard$/)
  await expect(page.getByRole('heading', { name: 'Cruscotto' })).toBeVisible()
  await shot(page, 'dashboard-it')
  await goto(page, '/en/dashboard')

  // Theme switcher: pin Dark, verify class + persistence across reload, revert to System.
  const themeTrigger = page.getByRole('combobox', { name: 'Color theme' }).first()
  // Hydration gate: the mounted flag renders the resolved-scheme label first.
  await expect(themeTrigger).toContainText('System', { timeout: 30_000 })
  await themeTrigger.click()
  await page.getByRole('option', { name: 'Dark', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await goto(page, '/en/dashboard')
  await expect(page.locator('html')).toHaveClass(/dark/)
  await shot(page, 'dashboard-dark')
  await expect(themeTrigger).toContainText('Dark', { timeout: 30_000 })
  await themeTrigger.click()
  await page.getByRole('option', { name: /System/ }).click()

  // Account menu opens (sign-out itself is exercised in test 13).
  await page.getByRole('button', { name: 'Account menu' }).first().click()
  await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
  await page.keyboard.press('Escape')
})

test('04 users: list, filters, create, detail, edit, delete, CSV export', async ({ page }) => {
  watchConsole(page)
  const tag = stamp()
  const email = `wt-user-${tag}@alpha.test`
  const fullName = `WT-User ${tag}`
  await loginAs(page, adminToken)
  await openReady(page, '/en/users')
  await shot(page, 'users-list')

  // create
  await page.getByRole('link', { name: 'New user' }).click()
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.getByLabel('Full name').fill(fullName)
  await page.getByLabel('Email').fill(email)
  await selectOption(page, 'role_id', 'Editor')
  await page.getByLabel('Occupation').fill('WT temp job')
  await shot(page, 'users-new')
  await page.getByRole('button', { name: 'Create user' }).click()
  await expect(page).toHaveURL(/\/en\/users\/[0-9a-f-]{36}$/)
  await expect(page.getByText('User created')).toBeVisible()
  await shot(page, 'users-detail')
  const detailUrl = page.url()

  // edit
  await page.getByRole('link', { name: 'Edit' }).first().click()
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await expect(page.getByLabel('Full name')).toHaveValue(fullName)
  await page.getByLabel('Occupation').fill('WT updated job')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('User updated')).toBeVisible()
  await goto(page, detailUrl)
  await expect(page.getByText('WT updated job')).toBeVisible()

  // search filter + clear
  await openReady(page, '/en/users')
  await page.getByRole('searchbox').fill(fullName)
  await page.getByRole('button', { name: 'Apply filters' }).click()
  const row = page.getByRole('row').filter({ hasText: email })
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: 'Clear' }).click()
  await expect(page.getByRole('link', { name: 'E2E admin' })).toBeVisible()

  // CSV export
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Export CSV' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.csv$/)
  const stream = await download.createReadStream()
  let csv = ''
  for await (const chunk of stream) csv += String(chunk)
  expect(csv).toContain('Full name')
  expect(csv).toContain(email)

  // delete (confirm dialog)
  await page.getByRole('searchbox').fill(fullName)
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await page
    .getByRole('row')
    .filter({ hasText: email })
    .getByRole('button', { name: 'Delete' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('User deleted')).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0)
  await shot(page, 'users-after-delete')
})

test('05 approvals: queue, detail, approve, reject (reason required)', async ({ page }) => {
  watchConsole(page)
  const tag = stamp()
  await loginAs(page, adminToken)

  const mkPending = async (label: string) => {
    const id = crypto.randomUUID()
    const email = `wt-approval-${label}-${tag}@alpha.test`
    const name = `WT-Approval ${label} ${tag}`
    await setCtx('wt-fixture')
    await conn.execute(
      'INSERT INTO pending_registrations (id, full_name, email, status) VALUES (?, ?, ?, ?)',
      [id, name, email, 'pending']
    )
    return { id, email, name }
  }
  const toApprove = await mkPending('ok')
  const toReject = await mkPending('no')

  await openReady(page, '/en/approvals')
  await expect(page.getByText(toApprove.name)).toBeVisible()
  await shot(page, 'approvals-list')

  // detail card
  await goto(page, `/en/approvals/${toApprove.id}`)
  await expect(page.getByRole('heading', { name: toApprove.name })).toBeVisible()
  await shot(page, 'approvals-detail')
  await goto(page, '/en/approvals')
  await page.waitForSelector('div[data-ready="true"]')

  // approve
  await page
    .getByRole('row', { name: new RegExp(toApprove.name) })
    .getByRole('button', { name: 'Approve' })
    .click()
  const approveDialog = page.getByRole('dialog')
  await approveDialog.getByLabel('Review notes (optional)').fill('wt welcome approve')
  await approveDialog.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByText('Registration approved')).toBeVisible()
  const [promoted] = await conn.execute('SELECT status FROM users WHERE email = ?', [
    toApprove.email,
  ])
  expect((promoted as Array<{ status: string }>)[0]?.status).toBe('active')

  // reject: blank reason blocked, then with reason. The approve success toast lasts
  // 3s and sonner's hover-pause can keep it alive — dismiss/wait it out first so it
  // cannot intercept the row click.
  await page.waitForTimeout(3500)
  await page
    .getByRole('row', { name: new RegExp(toReject.name) })
    .getByRole('button', { name: 'Reject' })
    .click()
  const rejectDialog = page.getByRole('dialog')
  await expect(rejectDialog.getByLabel('Rejection reason (required)')).toBeVisible()
  await rejectDialog.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(rejectDialog.getByRole('alert')).toContainText('Rejection reason is required')
  await rejectDialog.getByLabel('Rejection reason (required)').fill('wt reject reason')
  await rejectDialog.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.getByText('Registration rejected')).toBeVisible()
  await shot(page, 'approvals-after-review')
})

test('06 activities: create, participants add/remove, filter, edit, delete', async ({ page }) => {
  watchConsole(page)
  const tag = stamp()
  const title = `WT-Activity ${tag}`
  await loginAs(page, adminToken)
  await openReady(page, '/en/activities')
  await shot(page, 'activities-list')

  await page.getByRole('link', { name: 'New activity' }).click()
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.locator('#activity_type_id').click()
  await page.getByRole('option', { name: SEEDED_TYPE }).click()
  await page.getByLabel('Activity date').fill('2026-12-01')
  await page.getByLabel('Title', { exact: true }).fill(title)
  await page.getByLabel('Notes').fill('wt notes')
  await shot(page, 'activities-new')
  await page.getByRole('button', { name: 'Create activity' }).click()
  await expect(page.getByText('Activity created')).toBeVisible()
  await expect(page).toHaveURL(/\/en\/activities\/[0-9a-f-]{36}$/)
  const detailUrl = page.url()
  await shot(page, 'activities-detail')

  // participants
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.getByLabel('Add collaborator').click()
  await page.getByRole('option', { name: 'E2E active' }).first().click()
  await page.getByRole('button', { name: 'Add participant' }).click()
  await expect(page.getByText('Participant added')).toBeVisible()
  await page.reload()
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Remove participant' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Participant removed')).toBeVisible()

  // edit
  await goto(page, `${detailUrl}/edit`)
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(title)
  await page.getByLabel('Notes').fill('wt notes updated')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Activity updated')).toBeVisible()

  // date filter (inclusive from-bound)
  await openReady(page, '/en/activities')
  await page.getByLabel('From').fill('2026-12-01')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await expect(page.getByText(title)).toBeVisible()
  await page.getByRole('button', { name: 'Clear' }).click()

  // delete
  const row = page.getByRole('row', { name: new RegExp(title) })
  await row.getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Activity deleted')).toBeVisible()
  await expect(row).toHaveCount(0)
  await shot(page, 'activities-after-delete')
})

test('07 activity types catalog: create, deactivate, activate', async ({ page }) => {
  watchConsole(page)
  const name = `WT-Type ${stamp()}`
  await loginAs(page, adminToken)
  await goto(page, '/en/activities/types')
  await page.waitForSelector('div[data-ready="true"]', { timeout: 60_000 })
  await shot(page, 'activity-types')

  await page.getByRole('button', { name: 'New type' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByLabel('Description').fill('wt catalog entry')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByText('Activity type created')).toBeVisible()

  const row = page.getByRole('row', { name: new RegExp(name) })
  await row.getByRole('button', { name: 'Deactivate' }).click()
  await expect(page.getByText('Activity type deactivated')).toBeVisible()
  await row.getByRole('button', { name: 'Activate' }).click()
  await expect(page.getByText('Activity type activated')).toBeVisible()

  // unused type: delete allowed
  await row.getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Activity type deleted')).toBeVisible()
})

test('08 reception: visitor entry, registered entry, validation, filter, detail', async ({
  page,
}) => {
  watchConsole(page)
  const tag = stamp()
  const visitor = `WT-Visitor ${tag}`
  await loginAs(page, adminToken)
  await openReady(page, '/en/reception')
  await shot(page, 'reception-list')

  // visitor entry
  await page.getByRole('link', { name: 'Quick entry' }).click()
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.getByLabel('Entry time').fill('2026-12-10T14:30')
  await page.getByLabel('Visitor name').fill(visitor)
  await page.locator('#purpose').fill('wt parcel')
  await page.locator('#notes').fill(`wt-reception ${tag}`)
  await shot(page, 'reception-new')
  await page.getByRole('button', { name: 'Record entry' }).click()
  await expect(page.getByText('Reception entry recorded')).toBeVisible()
  await expect(page.getByText(visitor).first()).toBeVisible()

  // registered-user entry
  await goto(page, '/en/reception/new')
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.getByLabel('Entry time').fill('2026-12-11T09:15')
  await page.getByLabel('Registered user').click()
  await page.getByRole('option', { name: 'E2E active' }).first().click()
  await page.locator('#notes').fill(`wt-reception-user ${tag}`)
  await page.getByRole('button', { name: 'Record entry' }).click()
  await expect(page.getByText('Reception entry recorded')).toBeVisible()

  // both-blank identity blocked
  await goto(page, '/en/reception/new')
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.getByLabel('Entry time').fill('2026-12-12T10:00')
  await page.getByRole('button', { name: 'Record entry' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'user or visitor' }).first()).toBeVisible()

  // filter + detail (immutable: no delete controls)
  await openReady(page, '/en/reception')
  await page.getByLabel(/Search/).fill(visitor)
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await expect(page.getByText(visitor).first()).toBeVisible()
  const [rows] = await conn.execute('SELECT id FROM reception_entries WHERE visitor_name = ?', [
    visitor,
  ])
  const id = String((rows as Array<{ id: string }>)[0].id)
  await goto(page, `/en/reception/${id}`)
  await expect(page.getByRole('heading', { name: visitor })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  await shot(page, 'reception-detail')
})

test('09 administration: hub, access tokens generate/revoke, countries CRUD + search', async ({
  page,
}) => {
  watchConsole(page)
  const tag = stamp()
  const tokenName = `wt-token-${tag}`
  const country = `WT-Country ${tag}`
  await loginAs(page, adminToken)
  await goto(page, '/en/administration')
  await expect(page.getByRole('heading', { name: 'Administration' })).toBeVisible({
    timeout: 60_000,
  })
  await expect(page.getByRole('link', { name: 'Manage settings' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'View roles' })).toBeVisible()
  await shot(page, 'administration-hub')

  await goto(page, '/en/administration/settings')
  await expect(page.locator('div[data-ready="true"]')).toHaveCount(2, { timeout: 60_000 })
  await shot(page, 'settings')

  // external access token: generate → shown once → row (prefix only) → delete
  await page.getByRole('button', { name: 'Generate token' }).click()
  await page.waitForSelector('form[data-ready="true"]')
  await page.getByLabel('Name', { exact: true }).fill(tokenName)
  await page.getByLabel('Description').fill('walkthrough external read')
  await page.getByRole('button', { name: 'Generate token' }).last().click()
  await expect(page.locator('#created_token')).toBeVisible()
  const plaintext = (await page.locator('#created_token').textContent())!.trim()
  expect(plaintext).toMatch(/^aoat_/)
  await shot(page, 'token-created')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('cell', { name: tokenName })).toBeVisible()

  await page
    .getByRole('row')
    .filter({ hasText: tokenName })
    .getByRole('button', { name: 'Delete token' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Token deleted').first()).toBeVisible()

  // country: create (code auto-uppercase), search, deactivate, delete
  await page.getByRole('button', { name: 'New country' }).click()
  await page.waitForSelector('form[data-ready="true"]')
  await page.getByLabel('Name').fill(country)
  await page.getByLabel('Code').fill('w9')
  await page.getByLabel('Timezone').fill('Europe/Lisbon')
  await page.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByRole('cell', { name: country })).toBeVisible()
  await page.getByPlaceholder('Search by name, code or timezone…').fill(country)
  await expect(page.getByRole('cell', { name: country })).toBeVisible()
  const [codeRows] = await conn.execute('SELECT code FROM settings_countries WHERE name = ?', [
    country,
  ])
  expect((codeRows as Array<{ code: string }>)[0].code).toBe('W9')

  const countryRow = page.getByRole('row').filter({ hasText: country })
  await countryRow.getByRole('button', { name: 'Deactivate country' }).click()
  await expect(page.getByText('Country deactivated').first()).toBeVisible()
  await page
    .getByRole('row')
    .filter({ hasText: country })
    .getByRole('button', { name: 'Delete country' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Country deleted').first()).toBeVisible()
  await page.getByPlaceholder('Search by name, code or timezone…').fill('')
  await shot(page, 'settings-after-crud')
})

test('10 roles matrix: toggle on temp role, save, audited delta, restore', async ({ page }) => {
  watchConsole(page)
  // z.guid() on the action requires an RFC-9562 variant nibble (8/9/a/b) — randomUUID.
  const tempRoleId = crypto.randomUUID()
  const tempName = `WT-Role ${stamp()}`
  await setCtx('wt-fixture')
  await conn.execute('INSERT INTO roles (id, name, description, is_system) VALUES (?, ?, ?, ?)', [
    tempRoleId,
    tempName,
    'wt role fixture',
    false,
  ])

  try {
    await loginAs(page, adminToken)
    await goto(page, '/en/administration/roles')
    await page.waitForSelector('div[data-ready="true"]', { timeout: 60_000 })
    await shot(page, 'roles-matrix')

    const card = page.locator(`div:has(> div > h3:text-is("${tempName}"))`).last()
    await expect(card).toBeVisible()
    await card.getByRole('checkbox', { name: `${tempName}: users.read` }).check()
    await card.getByRole('checkbox', { name: `${tempName}: reception.read` }).check()
    // The Save button only renders when the draft is dirty — proves the toggles landed.
    const saveButton = page.getByRole('button', { name: /Save changes/ })
    await expect(saveButton).toBeVisible()
    await expect(card.getByRole('checkbox', { name: `${tempName}: users.read` })).toBeChecked()
    // Assert the DB delta (source of truth) BEFORE the transient toast: the save
    // toast auto-dismisses after 3s and slow CI renders can miss the window.
    await saveButton.click()
    await expect
      .poll(
        async () => {
          const [n] = await conn.execute(
            'SELECT COUNT(*) AS n FROM role_permissions WHERE role_id = ?',
            [tempRoleId]
          )
          return Number((n as Array<{ n: number }>)[0].n)
        },
        { timeout: 30_000 }
      )
      .toBe(2)

    const [links] = await conn.execute(
      'SELECT COUNT(*) AS n FROM role_permissions WHERE role_id = ?',
      [tempRoleId]
    )
    expect(Number((links as Array<{ n: number }>)[0].n)).toBe(2)

    // discard control works on a fresh dirty edit
    await page.waitForTimeout(3500) // let the save toast expire (sonner hover-pause)
    await card.getByRole('checkbox', { name: `${tempName}: logs.read` }).check()
    await page.getByRole('button', { name: 'Discard' }).click()
    await expect(page.getByRole('button', { name: /Save changes/ })).toHaveCount(0)
  } finally {
    await setCtx('wt-cleanup')
    await conn.execute('DELETE FROM role_permissions WHERE role_id = ?', [tempRoleId])
    await conn.execute('DELETE FROM roles WHERE id = ?', [tempRoleId])
  }
})

test('11 logs: filters, masked payload dialog', async ({ page }) => {
  watchConsole(page)
  await loginAs(page, adminToken)
  await goto(page, '/en/logs')
  await expect(page.getByRole('heading', { name: 'Audit logs' })).toBeVisible({ timeout: 60_000 })
  await page.waitForSelector('div[data-ready="true"]', { timeout: 60_000 })
  await expect(page.getByRole('row').first()).toBeVisible()
  await shot(page, 'logs-list')

  await selectOption(page, 'filter_action', 'Create')
  await selectOption(page, 'filter_entity', 'users')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  const firstRow = page.locator('tbody tr').first()
  await expect(firstRow.getByText('Create').first()).toBeVisible()
  // Pagination position is explicit (page number; "Last page" when the cursor ends).
  await expect(page.getByText('Page 1', { exact: true })).toBeVisible()

  await firstRow.getByRole('button').first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Audit entry' })).toBeVisible()
  await expect(dialog.getByText('Sensitive values (e.g. emails) are masked')).toBeVisible()
  await shot(page, 'logs-detail-dialog')
  await dialog.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Clear' }).click()
})

test('12 profile: edit fields, avatar upload/remove, validation gate', async ({ page }) => {
  watchConsole(page)
  await loginAs(page, adminToken)
  await goto(page, '/en/profile')
  await expect(page.getByRole('heading', { name: 'My profile' })).toBeVisible({ timeout: 60_000 })
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await shot(page, 'profile')

  // validation gate
  await page.locator('#full_name').fill('')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Full name is required' })).toBeVisible()
  await page.locator('#full_name').fill('E2E admin')

  // happy path
  await page.locator('#occupation').fill('WT profile job')
  await page.locator('#local_hour').fill('wt evenings')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Profile updated').first()).toBeVisible()
  await page.waitForTimeout(300)

  // avatar upload
  await goto(page, '/en/profile')
  await page.waitForSelector('form[data-ready="true"]', { timeout: 60_000 })
  await page.locator('#avatar_file').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: pngBuffer(),
  })
  await page.getByRole('button', { name: 'Upload', exact: true }).click()
  await expect(page.getByText('Photo updated').first()).toBeVisible()
  // The runtime avatar route must serve the NEW file immediately on the production
  // server (regression: public/ boot-snapshot 404) and the preview must render it:
  const [imgRow] = await conn.execute('SELECT image FROM users WHERE id = ?', [ADMIN_ID])
  const storedImage = String((imgRow as Array<{ image: string }>)[0].image)
  const servedUrl = `/api/avatars/${storedImage.split('/').pop()}`
  const fetched = await page.request.get(`${BASE}${servedUrl}`)
  expect(fetched.ok()).toBeTruthy()
  await expect(page.locator(`img[src="${servedUrl}"]`).first()).toBeVisible()
  await shot(page, 'profile-avatar')

  // remove
  await page.getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText('Photo removed').first()).toBeVisible()

  // restore fixture fields
  await setCtx('wt-cleanup')
  await conn.execute(
    'UPDATE users SET occupation = NULL, local_hour = NULL, image = NULL WHERE id = ?',
    [ADMIN_ID]
  )
})

test('13 least privilege (Read role) + sign out', async ({ page }) => {
  watchConsole(page)
  await loginAs(page, readToken)
  await goto(page, '/en/users')
  await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('link', { name: 'New user' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Export CSV' })).toHaveCount(0)

  await goto(page, '/en/users/new')
  await expect(page).toHaveURL(/\/en\/users$/)
  await goto(page, '/en/logs')
  await expect(page).toHaveURL(/\/en\/dashboard$/)
  await goto(page, '/en/approvals')
  await expect(page).toHaveURL(/\/en\/dashboard$/)
  await goto(page, '/en/administration/settings')
  await expect(page).toHaveURL(/\/en\/dashboard$/)
  await shot(page, 'read-role-dashboard')

  // sign out via the account menu. The action's redirect targets the canonical
  // AUTH_URL origin; wait for the session cookie to be cleared (the actual effect),
  // then land on the QA login page.
  await page.getByRole('button', { name: 'Account menu' }).first().click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect
    .poll(
      async () =>
        (await page.context().cookies(BASE)).find((c) => c.name === 'authjs.session-token')
          ?.value ?? '',
      { timeout: 30_000 }
    )
    .toBe('')
  // The action's redirect targets the canonical origin — settle any in-flight
  // navigation before driving the QA origin again (goto retries chrome-error races).
  await page.waitForTimeout(1500)
  await goto(page, '/en/login')
  await expect(page).toHaveURL(/\/en\/login$/, { timeout: 30_000 })
  await goto(page, '/en/dashboard')
  await expect(page).toHaveURL(/\/en\/login$/)
})
