import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import dotenv from 'dotenv'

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
const MARKER = 'ZZP9LOGS'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'
const SETTING_KEY = `phase9-setting-${Date.now()}` // RUN-unique (append-only audit)

const actor = vi.hoisted(() => ({
  session: null as {
    userId: string
    roleId: string
    status: 'active' | 'inactive' | 'suspended'
    permissions: string[]
  } | null,
}))

vi.mock('next/headers', () => ({
  headers: async () =>
    new Headers({
      'x-forwarded-for': '203.0.113.44',
      'user-agent': 'phase9-logs-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('logs flow (live app_db, Phase 9)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let logs: typeof import('@/features/logs/services/audit-log.service')
  let admin: typeof import('@/features/administration/services/administration.service')
  let operatorId = ''

  const ADMIN = () =>
    ({
      userId: operatorId,
      roleId: READ_ROLE,
      status: 'active',
      permissions: ['logs.read', 'settings.manage'],
    }) as never
  const READER = () =>
    ({
      userId: operatorId,
      roleId: READ_ROLE,
      status: 'active',
      permissions: ['users.read'],
    }) as never

  async function q(sqlText: string, params: unknown[] = []) {
    const [rows] = await conn.execute(sqlText, params as never[])
    return rows as Array<Record<string, unknown>>
  }

  async function insertUser(fullName: string, email: string): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase9-fixture'"
    )
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, fullName, email, READ_ROLE, 'active']
    )
    return id
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    await import('@/server/db/client')
    logs = await import('@/features/logs/services/audit-log.service')
    admin = await import('@/features/administration/services/administration.service')
    const client = await import('@/server/db/client')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase9-cleanup'"
    )
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM settings_generic WHERE id LIKE ?', ['%phase9-%'])
    operatorId = await insertUser(`${MARKER} Operator`, `${MARKER.toLowerCase()}@alpha.test`)
  })

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase9-cleanup'"
      )
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
      await conn.execute('DELETE FROM settings_generic WHERE id LIKE ?', ['%phase9-%'])
      conn.release()
    }
  })

  it('no session → UNAUTHORIZED on every read path', async () => {
    actor.session = null
    await expect(logs.listAuditLogs({}, {})).resolves.toMatchObject({
      success: false,
      error: { code: 'UNAUTHORIZED' },
    })
    await expect(logs.getAuditLogDetail({ id: randomUUID() })).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    })
    await expect(logs.getLogFilterOptions()).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    })
  })

  it('active session WITHOUT logs.read → FORBIDDEN, zero rows leaked', async () => {
    actor.session = READER()
    const list = await logs.listAuditLogs({}, {})
    expect(list.success).toBe(false)
    if (list.success) return
    expect(list.error.code).toBe('FORBIDDEN')
    const detail = await logs.getAuditLogDetail({ id: randomUUID() })
    expect(!detail.success && detail.error.code).toBe('FORBIDDEN')
    const options = await logs.getLogFilterOptions()
    expect(!options.success && options.error.code).toBe('FORBIDDEN')
  })

  it('admin list: non-empty, newest-first (occurred_at DESC), DTO shape', async () => {
    actor.session = ADMIN()
    const result = await logs.listAuditLogs({}, {})
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.data.length).toBeGreaterThan(0)
    const times = result.data.data.map((r) => Date.parse(r.occurred_at))
    for (let i = 1; i < times.length; i++) {
      expect(times[i - 1]!).toBeGreaterThanOrEqual(times[i]!)
    }
    const row = result.data.data[0]!
    expect(row).toHaveProperty('entity_type')
    expect(row).toHaveProperty('user_agent') // DTO addition beyond the sketch
    expect(typeof row.occurred_at).toBe('string')
  })

  it('action filter narrows to a single action; invalid action → VALIDATION_ERROR', async () => {
    actor.session = ADMIN()
    const result = await logs.listAuditLogs({ action: 'create' }, { limit: 50 })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.data.length).toBeGreaterThan(0)
    expect(result.data.data.every((r) => r.action === 'create')).toBe(true)
    const bad = await logs.listAuditLogs({ action: 'transfer' }, {})
    expect(!bad.success && bad.error.code).toBe('VALIDATION_ERROR')
    expect(!bad.success && bad.error.field).toBe('action')
  })

  it('user_id filter returns exactly the operator rows (trigger attribution)', async () => {
    actor.session = ADMIN()
    // Produce an audit row clearly attributed to the operator (trigger via settings write).
    const up = await admin.upsertGenericSetting({
      id: SETTING_KEY,
      type: 'string',
      value: 'phase9',
      description: null,
    })
    expect(up.success).toBe(true)

    const result = await logs.listAuditLogs({ user_id: operatorId }, { limit: 100 })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.data.length).toBeGreaterThan(0)
    expect(result.data.data.every((r) => r.user?.id === operatorId)).toBe(true)
    expect(result.data.data.some((r) => r.entity_type === 'settings_generic')).toBe(true)
  })

  it('entity_type filter + date range: future floor → empty; wide range keeps rows', async () => {
    actor.session = ADMIN()
    const narrowed = await logs.listAuditLogs(
      { entity_type: 'zzz_never_written', date_from: '2099-01-01T00:00:00.000Z' },
      {}
    )
    expect(narrowed.success).toBe(true)
    if (!narrowed.success) return
    expect(narrowed.data.data).toHaveLength(0)

    const bounded = await logs.listAuditLogs(
      {
        entity_type: 'users',
        date_from: '2000-01-01T00:00:00.000Z',
        date_to: '2099-01-01T00:00:00.000Z',
      },
      { limit: 50 }
    )
    expect(bounded.success).toBe(true)
    if (!bounded.success) return
    expect(bounded.data.data.length).toBeGreaterThan(0)
    expect(bounded.data.data.every((r) => r.entity_type === 'users')).toBe(true)
  })

  it('cursor paging: limit=1 advances past the top row and back-links previousCursor', async () => {
    actor.session = ADMIN()
    const first = await logs.listAuditLogs({ entity_type: 'users' }, { limit: 1 })
    expect(first.success).toBe(true)
    if (!first.success) return
    expect(first.data.data).toHaveLength(1)
    expect(first.data.hasNextPage).toBe(true)
    expect(first.data.nextCursor).toBeTruthy()
    expect(first.data.hasPreviousPage).toBe(false)

    const second = await logs.listAuditLogs(
      { entity_type: 'users' },
      { limit: 1, cursor: first.data.nextCursor! }
    )
    expect(second.success).toBe(true)
    if (!second.success) return
    expect(second.data.data).toHaveLength(1)
    expect(second.data.data[0]!.id).not.toBe(first.data.data[0]!.id)
    expect(Date.parse(second.data.data[0]!.occurred_at)).toBeLessThanOrEqual(
      Date.parse(first.data.data[0]!.occurred_at)
    )
    expect(second.data.hasPreviousPage).toBe(true)
  })

  it('detail: unknown id → NOT_FOUND; malformed → VALIDATION_ERROR on id', async () => {
    actor.session = ADMIN()
    const missing = await logs.getAuditLogDetail({ id: randomUUID() })
    expect(!missing.success && missing.error.code).toBe('NOT_FOUND')
    const malformed = await logs.getAuditLogDetail({ id: 'nope' })
    expect(!malformed.success && malformed.error.code).toBe('VALIDATION_ERROR')
    expect(!malformed.success && malformed.error.field).toBe('id')
  })

  it('masking: users create snapshot hides the email in the DTO but not in the DB', async () => {
    actor.session = ADMIN()
    const email = `${MARKER.toLowerCase()}-target@alpha.test`
    const uid = await insertUser(`${MARKER} Target`, email)

    // q() already unwraps mysql2's [rows, fields] tuple (administration-flow helper).
    const rows = await q(
      `SELECT id, CAST(new_data AS CHAR) AS new_data FROM audit_logs
       WHERE entity_type = 'users' AND entity_id = ? AND action = 'create'
       ORDER BY occurred_at DESC LIMIT 1`,
      [uid]
    )
    expect(rows.length).toBe(1)
    const rawJson = String(rows[0]!.new_data)
    expect(rawJson).toContain(email) // raw trail keeps the value (append-only source of truth)

    const detail = await logs.getAuditLogDetail({ id: String(rows[0]!.id) })
    expect(detail.success).toBe(true)
    if (!detail.success) return
    const snapshot = detail.data.new_data as { email?: string; full_name?: string }
    expect(snapshot.email).toBe(`${MARKER[0].toLowerCase()}***@alpha.test`)
    expect(snapshot.full_name).toBe(`${MARKER} Target`) // only email-shaped keys masked
    const serialized = JSON.stringify(detail.data)
    expect(serialized).not.toContain(email) // the DTO never carries the raw PII
  })

  it('filter options: entity_types sorted + include users; actors include the operator', async () => {
    actor.session = ADMIN()
    const result = await logs.getLogFilterOptions()
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.entity_types).toContain('users')
    expect(result.data.entity_types).toContain('settings_generic')
    expect([...result.data.entity_types].sort()).toEqual(result.data.entity_types)
    const operator = result.data.users.find((u) => u.id === operatorId)
    expect(operator?.full_name).toBe(`${MARKER} Operator`)
  })

  it('audit_logs is immutable from the app connection: UPDATE and DELETE both rejected', async () => {
    actor.session = ADMIN()
    const list = await logs.listAuditLogs({ entity_type: 'users' }, { limit: 1 })
    expect(list.success).toBe(true)
    if (!list.success) return
    const id = list.data.data[0]!.id

    await expect(q("UPDATE audit_logs SET action = 'login' WHERE id = ?", [id])).rejects.toThrow(
      /denied|immutable|not allowed|UPDATE/i
    )

    await expect(q('DELETE FROM audit_logs WHERE id = ?', [id])).rejects.toThrow(
      /denied|immutable|not allowed|DELETE/i
    )

    const still = await q('SELECT id FROM audit_logs WHERE id = ?', [id])
    expect(still.length).toBe(1)
  })
})
