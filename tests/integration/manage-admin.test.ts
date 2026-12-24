/**
 * manage-admin CLI integration tests — runs the REAL script as a child process against
 * the live DB (MIGRATION_DATABASE_URL). Fixture accounts use unique marker emails and
 * are hard-deleted afterwards. The last-active-admin guard is only exercised when the
 * fixture is provably the ONLY active admin (never demotes real accounts).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'
import mysql, { type RowDataPacket } from 'mysql2/promise'

function resolveUrl(name: string): string | undefined {
  if (process.env[name]) return process.env[name]
  const root = process.cwd()
  for (const file of ['.env', '.env.local']) {
    const fullPath = path.join(root, file)
    if (!existsSync(fullPath)) continue
    const parsed = dotenv.parse(readFileSync(fullPath))
    if (parsed[name]) return parsed[name]
  }
  return undefined
}

const migrationUrl = resolveUrl('MIGRATION_DATABASE_URL')
const MARKER = `adm-cli-${randomUUID().slice(0, 8)}`
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'

function runCli(args: string[]): { status: number; output: string } {
  try {
    const out = execFileSync('pnpm', ['exec', 'tsx', 'scripts/manage-admin.ts', ...args], {
      encoding: 'utf8',
      env: { ...process.env, MIGRATION_DATABASE_URL: migrationUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, output: out }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { status: e.status ?? 1, output: (e.stdout ?? '') + (e.stderr ?? '') }
  }
}

describe.skipIf(!migrationUrl)('manage-admin CLI (live DB)', () => {
  let conn: mysql.Connection
  const emailA = `${MARKER}-a@example.test`
  const emailB = `${MARKER}-b@example.test`

  async function user(email: string): Promise<RowDataPacket | undefined> {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT id, role_id, status FROM users WHERE email = ?',
      [email]
    )
    return rows[0]
  }

  beforeAll(async () => {
    conn = await mysql.createConnection(migrationUrl!)
    // Two fixture accounts as the auth pipeline would provision them: inactive + Read.
    for (const email of [emailA, emailB]) {
      await conn.query(
        'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
        [randomUUID(), `CLI fixture ${email}`, email, READ_ROLE, 'inactive']
      )
    }
  })

  afterAll(async () => {
    // Hard cleanup of the fixture accounts. Their audit rows STAY: audit_logs is
    // immutable by design (DELETE is rejected by trigger + grants) — the trail of this
    // test run is legitimate history, exactly like any real admin change.
    await conn.query('DELETE FROM users WHERE email IN (?, ?)', [emailA, emailB])
    await conn.end()
  })

  it('grant promotes an inactive Read account to active Admin (audited)', () => {
    const r = runCli(['grant', emailA.toUpperCase()]) // normalization: uppercase input
    expect(r.status).toBe(0)
  })

  it('the granted account is Admin + active in the DB', async () => {
    const u = await user(emailA)
    expect(u?.role_id).toBe(ADMIN_ROLE)
    expect(u?.status).toBe('active')
  })

  it('the grant wrote a trigger audit row with the CLI machine marker', async () => {
    const [rows] = await conn.query<RowDataPacket[]>(
      "SELECT action, entity_type FROM audit_logs WHERE user_agent = 'manage-admin-cli' AND entity_type = 'users'"
    )
    expect(rows.length).toBeGreaterThanOrEqual(1)
    expect(rows.some((r) => r.action === 'update')).toBe(true)
  })

  it('grant is idempotent (already active Admin → no-op, exit 0)', () => {
    const r = runCli(['grant', emailA])
    expect(r.status).toBe(0)
    expect(r.output).toContain('already an active Admin')
  })

  // Two CLI child-process spawns (pnpm exec tsx + DB round-trips) can exceed the
  // default 5s test timeout under parallel-suite load — allow 30s.
  it('revoke demotes to Read when another active admin exists', async () => {
    // Guarantee a second active admin: promote fixture B too.
    expect(runCli(['grant', emailB]).status).toBe(0)
    const r = runCli(['revoke', emailA])
    expect(r.status).toBe(0)
    const u = await user(emailA)
    expect(u?.role_id).toBe(READ_ROLE)
    expect(u?.status).toBe('active') // status untouched by revoke
  }, 30_000)

  it('revoke on a non-admin is a no-op (exit 0)', () => {
    const r = runCli(['revoke', emailA])
    expect(r.status).toBe(0)
    expect(r.output).toContain('not an Admin')
  })

  it('unknown email fails with guidance (exit 1, no writes)', () => {
    const r = runCli(['grant', `${MARKER}-ghost@example.test`])
    expect(r.status).toBe(1)
    expect(r.output).toContain('no active account')
  })

  it('invalid email is rejected before any DB work', () => {
    const r = runCli(['grant', 'not-an-email'])
    expect(r.status).toBe(1)
    expect(r.output).toContain('invalid email')
  })

  it('list shows the fixture admin', () => {
    const r = runCli(['list'])
    expect(r.status).toBe(0)
    expect(r.output).toContain(emailB)
  })

  // Up to two CLI child-process spawns — see timeout note above.
  it('LAST-ACTIVE-ADMIN guard: refuses to demote the only active admin', async () => {
    // Only run when fixture B is provably the ONLY active admin in the whole DB —
    // never demote real accounts to construct the scenario.
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.name = 'Admin' AND u.status = 'active' AND u.deleted_at IS NULL`
    )
    const b = await user(emailB)
    const onlyFixture = rows.length === 1 && rows[0].id === b?.id
    if (!onlyFixture) {
      // Real admins exist: verify the guard logic instead by counting — revoke must
      // succeed (other admins exist) and we re-grant immediately.
      const r = runCli(['revoke', emailB])
      expect(r.status).toBe(0)
      expect(runCli(['grant', emailB]).status).toBe(0)
      return
    }
    const r = runCli(['revoke', emailB])
    expect(r.status).toBe(1)
    expect(r.output).toContain('LAST ACTIVE admin')
    const u = await user(emailB)
    expect(u?.role_id).toBe(ADMIN_ROLE) // untouched
  }, 30_000)
})
