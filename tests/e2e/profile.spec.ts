import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { expect, request as pwRequest, test, type Page } from '@playwright/test'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { cookieFile, type E2eCookies } from './global-setup'

for (const file of ['.env.local', '.env']) {
  const p = path.join(process.cwd(), file)
  if (existsSync(p)) dotenv.config({ path: p })
}
const databaseUrl = process.env.DATABASE_URL

const cookies = JSON.parse(readFileSync(cookieFile(), 'utf-8')) as E2eCookies

const ADMIN_ID = 'e2e00000-0000-4000-8000-000000000005'
const ACTIVE_ID = 'e2e00000-0000-4000-8000-000000000001'
// Runtime storage dir (served by /api/avatars/[name]) — NOT public/, whose boot-time
// snapshot under `next start` is exactly the bug this suite now guards against.
const AVATAR_DIR = path.join(process.cwd(), 'storage', 'avatars')
/** Only files THIS run created are swept — real user uploads must survive cleanup. */
const createdFiles = new Set<string>()

let conn: mysql.Connection

function stamp() {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

/** Magic-correct PNG buffer (the server sniffs the 8-byte signature; rest is filler). */
function pngBuffer(size = 256) {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([magic, Buffer.alloc(Math.max(0, size - magic.length), 0x01)])
}

/** REAL decodable 1×1 PNG — the preview <img> must actually render it (naturalWidth). */
const REAL_PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

async function userRow(id: string): Promise<Record<string, unknown>> {
  const [rows] = await conn.execute(
    'SELECT full_name, occupation, local_hour, image FROM users WHERE id = ?',
    [id]
  )
  return (rows as Array<Record<string, unknown>>)[0]!
}

async function auditUpdateCount(entityId: string): Promise<number> {
  const [rows] = await conn.execute(
    "SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type = 'users' AND entity_id = ? AND action = 'update'",
    [entityId]
  )
  return Number((rows as Array<{ n: number }>)[0]!.n)
}

test.beforeAll(async () => {
  if (!databaseUrl) throw new Error('profile e2e: DATABASE_URL required')
  conn = await mysql.createConnection({
    uri: databaseUrl,
    multipleStatements: false,
    timezone: 'Z',
  })
})

test.afterAll(async () => {
  if (conn) {
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'e2e-profile-cleanup'"
    )
    for (const id of [ADMIN_ID, ACTIVE_ID]) {
      await conn.execute(
        'UPDATE users SET occupation = NULL, local_hour = NULL, image = NULL WHERE id = ?',
        [id]
      )
    }
    // sweep ONLY the files this run created (canonical-name guard as defense-in-depth):
    for (const f of createdFiles) {
      if (
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/.test(
          f
        ) &&
        existsSync(path.join(AVATAR_DIR, f))
      ) {
        unlinkSync(path.join(AVATAR_DIR, f))
      }
    }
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

async function openProfile(page: Page, locale = 'en') {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.goto(`/${locale}/profile`)
  await expect(page.getByRole('heading', { name: 'My profile' })).toBeVisible({
    timeout: 30_000,
  })
  await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
}

test.describe('profile self-service (admin)', () => {
  test('reads identity, edits own fields, uploads + removes an avatar; role/status unexposed', async ({
    page,
  }) => {
    const tag = stamp()
    await loginAs(page, cookies.admin)
    await openProfile(page)

    // nav entry now available for every role:
    await expect(page.getByRole('link', { name: 'Profile' })).toBeVisible()

    await expect(page.getByRole('main').getByText('e2e-admin@alpha.test')).toBeVisible()
    // CardTitle renders a <div> (not a heading) — text assertion instead:
    await expect(page.getByText('Account', { exact: true })).toBeVisible()
    // role + status badges are plain text inside the read-only card:
    await expect(page.getByText('Admin', { exact: true })).toBeVisible()
    await expect(page.getByText('Active', { exact: true })).toBeVisible()

    await expect(page.locator('#email')).toHaveCount(0)
    await expect(page.locator('#role_id')).toHaveCount(0)
    await expect(page.locator('#status')).toHaveCount(0)
    // no id ever crosses the wire — the session IS the target. (base-ui Selects
    // render aria-hidden form-owner inputs; they carry select values, never ids.)
    await expect(page.locator('form input[type="hidden"]:not([aria-hidden="true"])')).toHaveCount(0)

    // --- inline validation gate (no submit on blank name) ---
    await page.locator('#full_name').fill('')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Full name is required' })).toBeVisible()
    await page.locator('#full_name').fill('E2E admin')

    // --- happy path edit ---
    const occupation = `E2E P10 ${tag}`
    await page.locator('#occupation').fill(occupation)
    await page.locator('#local_hour').fill('late nights')
    const updatesBefore = await auditUpdateCount(ADMIN_ID)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Profile updated').first()).toBeVisible()

    let row = await userRow(ADMIN_ID)
    expect(row.occupation).toBe(occupation)
    expect(row.local_hour).toBe('late nights')
    expect(await auditUpdateCount(ADMIN_ID)).toBeGreaterThan(updatesBefore)
    // the success handler fires router.refresh() right after the toast — give it a beat
    // so the next openProfile's networkidle actually sees it (firefox goto-abort fix).
    await page.waitForTimeout(300)

    // survives a fresh navigation (server-sourced, not client state). NOTE: page.reload()
    // raced the router.refresh() flight in firefox (NS_BINDING_ABORTED) — goto is stable.
    await openProfile(page)
    await expect(page.locator('#occupation')).toHaveValue(occupation)

    await page.locator('#avatar_file').setInputFiles({
      name: 'avatar.png',
      mimeType: 'image/png',
      buffer: REAL_PNG_1PX,
    })
    await expect(page.getByText(`Selected: avatar.png`)).toBeVisible()
    // Pre-upload preview: the blob: URL must actually RENDER (CSP img-src blob: —
    // regression guard for the "choose shows no preview" bug).
    const preview = page.getByRole('img', { name: 'Profile photo preview' })
    await expect(preview).toHaveAttribute('src', /^blob:/)
    await expect
      .poll(() => preview.evaluate((img) => (img as HTMLImageElement).naturalWidth > 0))
      .toBe(true)
    await page.getByRole('button', { name: 'Upload', exact: true }).click()
    await expect(page.getByText('Photo updated').first()).toBeVisible()

    row = await userRow(ADMIN_ID)
    const imageUrl = String(row.image)
    expect(imageUrl).toMatch(/^\/uploads\/avatars\/[0-9a-f-]{36}\.png$/)
    const storedName = path.basename(imageUrl)
    createdFiles.add(storedName)
    expect(existsSync(AVATAR_DIR) && readdirSync(AVATAR_DIR).includes(storedName)).toBeTruthy()
    // The runtime route serves the bytes IMMEDIATELY (no server restart) — regression
    // guard for the public/-snapshot 404 bug — and the <img> points at that route:
    const servedUrl = `/api/avatars/${storedName}`
    const fetched = await page.request.get(servedUrl)
    expect(fetched.ok()).toBeTruthy()
    expect(fetched.headers()['content-type']).toBe('image/png')
    await expect(page.locator(`img[src="${servedUrl}"]`).first()).toBeVisible()
    // anonymous access to the avatar route is refused (own auth, proxy excludes /api):
    const anon = await pwRequest.newContext({ baseURL: 'http://localhost:3000' })
    try {
      const anonRes = await anon.get(servedUrl)
      expect(anonRes.status()).toBe(401)
    } finally {
      await anon.dispose()
    }

    // --- oversized upload is refused before any state change ---
    await page.locator('#avatar_file').setInputFiles({
      name: 'huge.png',
      mimeType: 'image/png',
      buffer: pngBuffer(2 * 1024 * 1024 + 4096),
    })
    await expect(page.getByText('The image exceeds the maximum size of 2 MB.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Upload', exact: true })).toHaveCount(0)
    expect((await userRow(ADMIN_ID)).image).toBe(imageUrl)

    await page.getByRole('button', { name: 'Remove' }).click()
    await expect(page.getByRole('heading', { name: 'Confirm deletion' })).toBeVisible()
    await expect(page.getByText('delete your profile photo?')).toBeVisible()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByText('Photo removed').first()).toBeVisible()

    expect((await userRow(ADMIN_ID)).image).toBeNull()
    await expect
      .poll(() => !(existsSync(AVATAR_DIR) && readdirSync(AVATAR_DIR).includes(storedName)))
      .toBe(true)
  })

  test('Read user reaches their own profile (all roles hold profile.self)', async ({ page }) => {
    const tag = stamp()
    await loginAs(page, cookies.active)
    await openProfile(page)

    await expect(page.getByRole('main').getByText('e2e-active@alpha.test')).toBeVisible()
    await expect(page.getByText('Read', { exact: true })).toBeVisible()
    await expect(page.getByText('Active', { exact: true })).toBeVisible()

    const occupation = `E2E P10b ${tag}`
    await page.locator('#occupation').fill(occupation)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Profile updated').first()).toBeVisible()

    // self-scoping proof: the row written is the SESSION user; the admin row is untouched.
    const mine = await userRow(ACTIVE_ID)
    expect(mine.occupation).toBe(occupation)
    const admin = await userRow(ADMIN_ID)
    expect(String(admin.occupation ?? '')).not.toBe(occupation)
  })
})
