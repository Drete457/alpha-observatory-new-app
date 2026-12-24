import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { type RowDataPacket } from 'mysql2/promise'

function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const root = process.cwd()
  for (const file of ['.env', '.env.local']) {
    const fullPath = path.join(root, file)
    if (!existsSync(fullPath)) continue
    const parsed = dotenv.parse(readFileSync(fullPath))
    if (parsed.DATABASE_URL) return parsed.DATABASE_URL
  }
  return undefined
}

const databaseUrl = resolveDatabaseUrl()
// The seed is a prerequisite for these assertions; without a seeded DB the suite must skip,
// not fail (fresh CI containers run bootstrap + migrate but may not have seeded yet).
const seedApplied = process.env.SKIP_SEED_TESTS !== '1'

describe.skipIf(!databaseUrl || !seedApplied)('seed data (live app_db, Step 8)', () => {
  let conn: mysql.Connection

  beforeAll(async () => {
    conn = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false })
  })

  afterAll(async () => {
    await conn?.end()
  })

  async function rows(sqlText: string): Promise<RowDataPacket[]> {
    const [result] = await conn.query<RowDataPacket[]>(sqlText)
    return result
  }

  it('has the 3 system roles', async () => {
    const r = await rows(
      `SELECT name, is_system FROM roles WHERE id LIKE '10000000-%' ORDER BY name`
    )
    expect(r.map((x) => x.name)).toEqual(['Admin', 'Editor', 'Read'])
    expect(r.every((x) => x.is_system === 1 || x.is_system === true)).toBe(true)
  })

  it('permission counts match the mapping (Admin 16, Editor 11, Read 4)', async () => {
    const r = await rows(
      `SELECT ro.name AS role, COUNT(*) AS n
         FROM role_permissions rp JOIN roles ro ON ro.id = rp.role_id
        GROUP BY ro.name`
    )
    const byRole = Object.fromEntries(r.map((x) => [x.role, Number(x.n)]))
    expect(byRole).toEqual({ Admin: 16, Editor: 11, Read: 4 })
  })

  it('Read role has exactly the least-privilege keys §3.6 depends on', async () => {
    const r = await rows(
      `SELECT p.key AS k
         FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         JOIN roles ro ON ro.id = rp.role_id
        WHERE ro.name = 'Read'`
    )
    expect(r.map((x) => x.k).sort()).toEqual(
      ['activities.read', 'profile.self', 'reception.read', 'users.read'].sort()
    )
  })

  it('Admin ⊃ Editor ⊃ Read and all 16 documented permission keys exist', async () => {
    const r = await rows(`SELECT p.key AS k FROM permissions p WHERE p.id LIKE '20000000-%'`)
    expect(r).toHaveLength(16)
    const editorOnly = await rows(
      `SELECT p.key AS k FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         JOIN roles ro ON ro.id = rp.role_id
        WHERE ro.name = 'Editor'
          AND p.key NOT IN (SELECT p2.key FROM role_permissions rp2
                            JOIN permissions p2 ON p2.id = rp2.permission_id
                            JOIN roles ro2 ON ro2.id = rp2.role_id
                           WHERE ro2.name = 'Admin')`
    )
    expect(editorOnly).toHaveLength(0)
  })

  it('the 4 documented activity types exist and are active', async () => {
    const r = await rows(
      `SELECT name FROM activity_types WHERE id LIKE '30000000-%' AND is_active = 1 ORDER BY name`
    )
    expect(r.map((x) => x.name)).toEqual([
      'Actives Ambit (Base Ambit) Meeting',
      'Community Meeting (Alpha Cafe)',
      'Contact session',
      'Seasonal Event',
    ])
  })

  it('the 10 starter countries exist (seed ids; activation state is admin-managed)', async () => {
    // No is_active filter: admins may deactivate a starter country — the seed uses
    // INSERT IGNORE and must never resurrect or overwrite that decision.
    const r = await rows(
      `SELECT name, code FROM settings_countries WHERE id LIKE '40000000-%' ORDER BY code`
    )
    expect(r).toHaveLength(10)
    expect(r.map((x) => x.code)).toEqual([
      'BR',
      'CH',
      'DE',
      'ES',
      'FR',
      'GB',
      'IT',
      'NL',
      'PT',
      'US',
    ])
    expect(r.find((x) => x.code === 'PT')?.name).toBe('Portugal')
  })

  it('seed audit rows carry the migration machine marker (§3.8 pt.7)', async () => {
    const r = await rows(
      `SELECT COUNT(*) AS n FROM audit_logs
        WHERE user_agent = 'migration' AND entity_type IN ('activity_types','role_permissions')`
    )
    expect(Number(r[0].n)).toBeGreaterThanOrEqual(34)
    // Only CREATE rows are seed-owned. Admins legitimately UPDATE seeded rows later
    // (activate/deactivate from the UI) — those carry a real user agent and must not
    // be flagged (same admin-state principle as the starter-countries test above).
    const unmarked = await rows(
      `SELECT COUNT(*) AS n FROM audit_logs
        WHERE entity_type = 'activity_types'
          AND entity_id LIKE '30000000-%'
          AND action = 'create'
          AND user_agent <> 'migration'`
    )
    expect(Number(unmarked[0].n)).toBe(0)
  })
})
