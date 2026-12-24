import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'

for (const file of ['.env.local', '.env']) {
  const p = path.join(process.cwd(), file)
  if (existsSync(p)) dotenv.config({ path: p })
}
const databaseUrl = process.env.DATABASE_URL

let conn: mysql.Connection

test.beforeAll(async () => {
  if (databaseUrl) {
    conn = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false })
  }
})

test.afterAll(async () => {
  if (conn) await conn.end()
})

async function queryPending(email: string) {
  const [rows] = await conn.execute(
    'SELECT id, status, full_name, ip_address FROM pending_registrations WHERE email = ?',
    [email]
  )
  return rows as Array<{ id: string; status: string; full_name: string; ip_address: string | null }>
}

async function queryAudit(entityId: string) {
  const [rows] = await conn.execute(
    "SELECT action, user_id, user_agent FROM audit_logs WHERE entity_type = 'pending_registrations' AND entity_id = ?",
    [entityId]
  )
  return rows as Array<{ action: string; user_id: string | null; user_agent: string | null }>
}

function uniqueEmail(label: string) {
  return `e2e-reg-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@alpha.test`
}

async function openForm(page: import('@playwright/test').Page, locale = 'en') {
  await page.goto(`/${locale}/registration`)
  // Hydration guard: clicking Submit before React attaches handleSubmit would fire a
  // native GET submit (unhydrated form), flaking the interaction specs. Generous
  // timeout: under 4-core load the dev server compiles the route lazily on first hit.
  await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
}

test.describe('public registration', () => {
  test('tier-1 route is reachable without a session and renders the form', async ({ page }) => {
    await page.goto('/en/registration')
    await expect(page.getByText('Registration', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Full name')).toBeVisible()
    await expect(page.getByLabel('Email')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Submit registration' })).toBeVisible()
    const honeypot = page.locator('#website')
    await expect(honeypot).toBeAttached()
  })

  test('localized on it and es', async ({ page }) => {
    await page.goto('/it/registration')
    await expect(page.getByText('Registrazione', { exact: true })).toBeVisible()
    await page.goto('/es/registration')
    await expect(page.getByText('Registro', { exact: true })).toBeVisible()
  })

  test.skip(!databaseUrl, 'DATABASE_URL not configured')

  test('happy path: submits → success page + pending row + create audit row', async ({ page }) => {
    const email = uniqueEmail('ok')
    await openForm(page)
    await page.getByLabel('Full name').fill('E2E Registrant')
    await page.getByLabel('Email').fill(` ${email.toUpperCase()} `)
    await page.getByRole('button', { name: 'Submit registration' }).click()

    await expect(page).toHaveURL(/\/en\/registration\/success$/)
    await expect(page.getByRole('heading', { name: 'Thank you!' })).toBeVisible()

    const rows = await queryPending(email.toLowerCase())
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('pending')
    expect(rows[0].full_name).toBe('E2E Registrant')
    const audits = await queryAudit(rows[0].id)
    expect(audits.map((a) => a.action)).toEqual(['create'])

    await conn.execute('DELETE FROM pending_registrations WHERE id = ?', [rows[0].id])
  })

  test('duplicate pending email → SAME generic success (no enumeration), exactly one row', async ({
    page,
  }) => {
    const email = uniqueEmail('dup')
    await openForm(page)
    // Both passes land on the same success page —
    // the response must not reveal that the email is already awaiting review.
    for (const pass of [1, 2]) {
      await page.getByLabel('Full name').fill(`E2E Dup ${pass}`)
      await page.getByLabel('Email').fill(email)
      await page.getByRole('button', { name: 'Submit registration' }).click()
      await expect(page).toHaveURL(/\/en\/registration\/success$/)
      if (pass === 1) await openForm(page)
    }
    const rows = await queryPending(email)
    expect(rows).toHaveLength(1)
    expect(rows[0].full_name).toBe('E2E Dup 1') // second pass did NOT overwrite
    await conn.execute('DELETE FROM pending_registrations WHERE id = ?', [rows[0].id])
  })

  test('tampered submission (bot fills honeypot) → rejected, zero rows', async ({ page }) => {
    const email = uniqueEmail('bot')
    await openForm(page)
    await page.getByLabel('Full name').fill('E2E Bot')
    await page.getByLabel('Email').fill(email)
    // Simulate a bot: the hidden honeypot input receives a value.
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('#website')!
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, 'http://spam.example')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.getByRole('button', { name: 'Submit registration' }).click()

    await expect(page.getByText('Security check failed').first()).toBeVisible()
    await expect(page).toHaveURL(/\/en\/registration$/)
    const rows = await queryPending(email)
    expect(rows).toHaveLength(0)
  })

  test('client + server validation: blank submission blocked with field errors', async ({
    page,
  }) => {
    await openForm(page)
    await page.getByRole('button', { name: 'Submit registration' }).click()
    await expect(page.getByText('Full name is required').first()).toBeVisible()
    await expect(page.getByText('Invalid email address').first()).toBeVisible()
    await expect(page).toHaveURL(/\/en\/registration$/)
  })

  test('contacted-by combobox: search filters, only ACTIVE users listed, pick → stored on submit', async ({
    page,
  }) => {
    const email = uniqueEmail('collab')
    await openForm(page)
    const input = page.getByLabel('Contacted by')
    await input.click()

    // Search server-side (debounced): fixtures from e2e global-setup.
    await input.fill('E2E ad')
    const option = page.getByRole('option', { name: 'E2E admin' })
    await expect(option).toBeVisible()

    // Suspended / inactive / soft-deleted users must NEVER be offered.
    await input.fill('E2E')
    await expect(page.getByRole('option', { name: 'E2E admin' })).toBeVisible()
    await expect(page.getByRole('option', { name: 'E2E suspended' })).toHaveCount(0)
    await expect(page.getByRole('option', { name: 'E2E inactive' })).toHaveCount(0)
    await expect(page.getByRole('option', { name: 'E2E Ghost' })).toHaveCount(0)

    // No match → empty state.
    await input.fill('zzz-no-such-name')
    await expect(page.getByText('No matching names.')).toBeVisible()

    // Pick the admin collaborator, then submit the registration.
    await input.fill('E2E ad')
    await page.getByRole('option', { name: 'E2E admin' }).click()
    await expect(input).toHaveValue('E2E admin')

    await page.getByLabel('Full name').fill('E2E Collab Registrant')
    await page.getByLabel('Email').fill(email)
    await page.getByRole('button', { name: 'Submit registration' }).click()
    await expect(page).toHaveURL(/\/en\/registration\/success$/)

    const [rows] = await conn.execute(
      'SELECT contacted_by_id FROM pending_registrations WHERE email = ?',
      [email]
    )
    const picked = rows as Array<{ contacted_by_id: string | null }>
    expect(picked).toHaveLength(1)
    expect(picked[0].contacted_by_id).toBeTruthy()
    const [admins] = await conn.execute("SELECT id FROM users WHERE email = 'e2e-admin@alpha.test'")
    expect(picked[0].contacted_by_id).toBe((admins as Array<{ id: string }>)[0].id)

    await conn.execute('DELETE FROM pending_registrations WHERE email = ?', [email])
  })

  test('contacted-by is OPTIONAL: clearing the pick submits with NULL contacted_by_id', async ({
    page,
  }) => {
    const email = uniqueEmail('collab-none')
    await openForm(page)
    const input = page.getByLabel('Contacted by')
    await input.click()
    await input.fill('E2E ad')
    await page.getByRole('option', { name: 'E2E admin' }).click()
    await page.getByRole('button', { name: 'Clear the selected contact' }).click()
    await expect(input).toHaveValue('')

    await page.getByLabel('Full name').fill('E2E No Collab')
    await page.getByLabel('Email').fill(email)
    await page.getByRole('button', { name: 'Submit registration' }).click()
    await expect(page).toHaveURL(/\/en\/registration\/success$/)

    const [rows] = await conn.execute(
      'SELECT contacted_by_id FROM pending_registrations WHERE email = ?',
      [email]
    )
    expect((rows as Array<{ contacted_by_id: string | null }>)[0].contacted_by_id).toBeNull()
    await conn.execute('DELETE FROM pending_registrations WHERE email = ?', [email])
  })
})
