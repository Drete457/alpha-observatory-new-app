/**
 * Admin dashboard overview (dashboard.overview):
 * - Admin sees stat cards, online list (with their own heartbeat), health card.
 * - The (shell) layout heartbeat writes user_presence on navigation.
 * - Read role sees only the personal dashboard (no overview section).
 * Fixtures/cookies come from tests/e2e/global-setup.ts (shared with the suite).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { cookieFile, FIXTURE_IDS, type E2eCookies } from './global-setup'

function loadEnv(): void {
  for (const file of ['.env.local', '.env']) {
    const p = path.join(process.cwd(), file)
    if (existsSync(p)) dotenv.config({ path: p })
  }
}
loadEnv()

const cookies: E2eCookies = JSON.parse(readFileSync(cookieFile(), 'utf-8'))
let conn: mysql.Connection

test.beforeAll(async () => {
  conn = await mysql.createConnection({ uri: process.env.DATABASE_URL!, timezone: 'Z' })
})

test.afterAll(async () => {
  await conn?.end()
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

test.describe('admin overview', () => {
  test('admin sees stats, online list (self heartbeat) and health; presence row written', async ({
    page,
  }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/en/dashboard')
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 60_000 })

    const overview = page.getByRole('region', { name: 'Admin overview' })
    await expect(overview).toBeVisible()

    // Stat cards render numeric values.
    for (const label of [
      'Registered users',
      'Pending registrations',
      'Activities (all time)',
      'Reception entries (all time)',
      'New users this month',
      'Audit log entries',
    ]) {
      await expect(overview.getByText(label, { exact: true })).toBeVisible()
    }

    // Online list contains the admin fixture itself (heartbeat from the shell layout).
    // No exact:true — CardTitle also contains the count badge text.
    const online = overview.getByText('Online now')
    await expect(online).toBeVisible()
    await expect(overview.getByText('E2E admin', { exact: true })).toBeVisible()
    await expect(overview.getByText('e2e-admin@alpha.test')).toBeVisible()

    // Health card: DB reachable + uptime.
    await expect(overview.getByText('Application health')).toBeVisible()
    await expect(overview.getByText('Healthy', { exact: true })).toBeVisible()
    await expect(overview.getByText('Uptime', { exact: true })).toBeVisible()

    // Heartbeat persisted with a DB-clock timestamp inside the online window.
    const [rows] = await conn.query('SELECT last_seen_at FROM user_presence WHERE user_id = ?', [
      FIXTURE_IDS.admin,
    ])
    const presence = rows as Array<{ last_seen_at: Date }>
    expect(presence).toHaveLength(1)
    const ageMs = Date.now() - new Date(presence[0].last_seen_at).getTime()
    expect(ageMs).toBeLessThan(5 * 60_000)
    expect(ageMs).toBeGreaterThan(-60_000) // tolerate small clock skew, never future-far
  })

  test('overview localized on it', async ({ page }) => {
    await loginAs(page, cookies.admin)
    await page.goto('/it/dashboard')
    await expect(page.getByRole('heading', { name: 'Cruscotto' })).toBeVisible({ timeout: 60_000 })
    const overview = page.getByRole('region', { name: 'Panoramica amministratore' })
    await expect(overview).toBeVisible()
    await expect(overview.getByText('Utenti registrati', { exact: true })).toBeVisible()
    // CardTitle wraps the label + count badge — exact:true would miss the badge text.
    await expect(overview.getByText('Online adesso')).toBeVisible()
  })
})

test.describe('least privilege', () => {
  test('Read role sees the personal dashboard but NOT the admin overview', async ({ page }) => {
    await loginAs(page, cookies.active)
    await page.goto('/en/dashboard')
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText('Hello, E2E active')).toBeVisible()
    await expect(page.getByRole('region', { name: 'Admin overview' })).toHaveCount(0)
    await expect(page.getByText('Application health')).toHaveCount(0)
    await expect(page.getByText('Online now')).toHaveCount(0)
  })
})
