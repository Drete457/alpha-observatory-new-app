/**
 * Complements (does not duplicate) the per-phase evidence:
 *  - HttpOnly/SameSite session cookie minting: tests/integration/auth-endpoints.test.ts
 *  - CSP directive invariants: tests/unit/csp.test.ts
 *  - least-privilege grants: scripts/bootstrap-db.ts verify() + integration suites
 *  - RBAC on actions/services: the *-flow integration suites (no session → UNAUTHORIZED)
 * This spec proves the HTTP SURFACE end-to-end on the running dev server: security
 * headers on documents, defense-in-depth re-authorization on the export route, and that
 * the server-action endpoint refuses forged calls.
 */
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { cookieFile, type E2eCookies } from './global-setup'

const cookies = JSON.parse(readFileSync(cookieFile(), 'utf-8')) as E2eCookies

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

test.describe('security headers (document responses)', () => {
  test('login document carries CSP + the next.config baseline headers', async ({ page }) => {
    const response = await page.goto('/en/login')
    const headers = response?.headers() ?? {}

    const csp = headers['content-security-policy'] ?? ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain("object-src 'none'")

    // next.config.ts headers()
    expect(headers['x-frame-options']).toBe('DENY')
    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
    expect(headers['permissions-policy']).toContain('camera=()')
    // HSTS present (applied by browsers only on HTTPS),
    // framework fingerprint suppressed.
    expect(headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains')
    expect(headers['x-powered-by']).toBeUndefined()
    // Cross-origin isolation companions (security guide §3.4/§3.5).
    expect(headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups')
    expect(headers['cross-origin-resource-policy']).toBe('same-origin')
  })

  test('protected document also carries the CSP header', async ({ page }) => {
    await loginAs(page, cookies.admin)
    const response = await page.goto('/en/dashboard')
    expect(response?.headers()['content-security-policy'] ?? '').toContain("default-src 'self'")
  })
})

test.describe('export route defense-in-depth (proxy excludes /api)', () => {
  test('no session → 401 JSON, never CSV', async ({ request }) => {
    const res = await request.get('/api/export/users')
    expect(res.status()).toBe(401)
    expect(res.headers()['content-type']).toMatch(/application\/json/)
    const body = await res.json()
    expect(body.error.code).toBe('UNAUTHORIZED')
  })

  test('active Read user (no exports.csv) → 403', async ({ request }) => {
    const res = await request.get('/api/export/users', {
      headers: { cookie: `authjs.session-token=${cookies.active}` },
    })
    expect(res.status()).toBe(403)
    const body = await res.json()
    expect(body.error.code).toBe('FORBIDDEN')
  })

  test('malformed filter params → 400 VALIDATION_ERROR (Zod re-validation)', async ({
    request,
  }) => {
    const res = await request.get('/api/export/users?status=not-a-status', {
      headers: { cookie: `authjs.session-token=${cookies.admin}` },
    })
    expect(res.status()).toBe(400)
    const body = await res.json()
    expect(body.error.code).toBe('VALIDATION_ERROR')
  })

  test('admin → 200 text/csv with BOM header row', async ({ request }) => {
    const res = await request.get('/api/export/users', {
      headers: { cookie: `authjs.session-token=${cookies.admin}` },
    })
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toMatch(/text\/csv/)
    const text = await res.text()
    // optional BOM + the first header cell (csv-export.service EXPORT_HEADERS[0])
    expect(/^(\uFEFF)?Full name/.test(text)).toBe(true)
  })
})

test.describe('direct server action abuse attempts', () => {
  test('POST to a protected page WITHOUT the Next-Action header executes no action', async ({
    request,
  }) => {
    // Server actions ride POST /{route} with the Next-Action id header. A plain POST
    // (no header) never reaches the action layer: Next answers 405 or re-renders the
    // route as an HTML document (dev behavior) — what must NEVER happen is an
    // ActionResult JSON (that would prove the action ran) or any mutation.
    const res = await request.post('/en/users', {
      headers: { cookie: `authjs.session-token=${cookies.admin}` },
      data: 'junk',
    })
    expect([405, 200]).toContain(res.status())
    if (res.status() === 200) {
      expect(res.headers()['content-type']).toMatch(/text\/html/)
      const body = await res.text()
      expect(body).not.toMatch(/"success":\s*true/) // no ActionResult payload
    }
  })

  test('POST with a FORGED Next-Action id is rejected (400)', async ({ request }) => {
    const res = await request.post('/en/users', {
      headers: {
        cookie: `authjs.session-token=${cookies.admin}`,
        'Next-Action': 'deadbeefdeadbeefdeadbeefdeadbeef',
      },
      data: JSON.stringify([{}]),
    })
    // Unknown action id → Next 400; a leaked stack or 200 here would be the finding.
    expect(res.status()).toBe(400)
    expect(await res.text()).not.toMatch(/at .*\.ts:\d+/) // no internal stack disclosure
  })

  test('actions run under an authenticated session still enforce RBAC (Read deep-link bounced)', async ({
    page,
  }) => {
    // The UI path for the same guarantee is users.spec.ts "least privilege"; here we
    // prove the write-form deep link itself (users/new page guard redirect) — the Read
    // user cannot even reach the form that would call createUserAction.
    await loginAs(page, cookies.active) // Read role
    await page.goto('/en/users/new')
    await expect(page).toHaveURL(/\/en\/users$/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Users/i)
    await expect(page.getByRole('link', { name: 'New user' })).toHaveCount(0)
  })

  test('Editor cannot self-promote to Admin through the edit form', async ({ page }) => {
    // The Editor CAN reach the form (users.write) and can select the Admin role in
    // the UI — the SERVICE must refuse the grant (permission-subset guard) and the
    // DB row must keep the Editor role.
    await loginAs(page, cookies.editor)
    await page.goto('/en/users/e2e00000-0000-4000-8000-000000000006/edit')
    await page.waitForSelector('form[data-ready="true"]', { timeout: 30_000 })
    await page.locator('#role_id').click()
    await page.getByRole('option', { name: 'Admin', exact: true }).click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    // Destructive toast (FORBIDDEN mapping) — and the role in DB is unchanged.
    await expect(page.getByText('You do not have permission to manage users').first()).toBeVisible()
    const { expect: pwExpect } = await import('@playwright/test')
    const mysql = await import('mysql2/promise')
    const conn = await mysql.createConnection({
      uri: process.env.DATABASE_URL!,
      multipleStatements: false,
    })
    try {
      const [rows] = await conn.execute('SELECT role_id FROM users WHERE id = ?', [
        'e2e00000-0000-4000-8000-000000000006',
      ])
      pwExpect((rows as Array<{ role_id: string }>)[0].role_id).toBe(
        '10000000-0000-4000-8000-000000000002'
      )
    } finally {
      await conn.end()
    }
  })
})
