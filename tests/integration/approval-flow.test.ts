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
const MARKER = 'ZZP5SVC'
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const EDITOR_ROLE = '10000000-0000-4000-8000-000000000002'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'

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
      'x-forwarded-for': '203.0.113.10',
      'user-agent': 'phase5-approval-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('approval flow (live app_db, Phase 5)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let service: typeof import('@/features/approvals/services/approval.service')
  let operatorId = ''

  const REVIEWER = () =>
    ({
      userId: operatorId,
      roleId: ADMIN_ROLE,
      status: 'active',
      permissions: ['approvals.review', 'approvals.approve', 'approvals.reject', 'users.read'],
    }) as never

  const READ_ONLY = () =>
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

  /** Direct pending insert (fixture style: explicit NULL audit ctx on THIS connection). */
  async function insertPending(email: string, fullName: string, roleId: string | null) {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase5-fixture'"
    )
    await conn.execute(
      'INSERT INTO pending_registrations (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, fullName, email, roleId, 'pending']
    )
    return id
  }

  async function auditActions(entityType: string, entityId: string): Promise<string[]> {
    const rows = await q(
      'SELECT action FROM audit_logs WHERE entity_type = ? AND entity_id = ? ORDER BY occurred_at',
      [entityType, entityId]
    )
    return rows.map((r) => String(r.action))
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    const client = await import('@/server/db/client')
    service = await import('@/features/approvals/services/approval.service')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    // cleanup leftovers of interrupted runs (audit rows stay — append-only)
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase5-cleanup'"
    )
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM pending_registrations WHERE email LIKE ?', [`%${MARKER}%`])

    // operator: real users row (FK for audit_logs.user_id / reviewed_by_id / created_by)
    operatorId = randomUUID()
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [
        operatorId,
        `E2E ${MARKER} Operator`,
        `${MARKER.toLowerCase()}-op@alpha.test`,
        READ_ROLE,
        'active',
      ]
    )
  })

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase5-cleanup'"
      )
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
      await conn.execute('DELETE FROM pending_registrations WHERE email LIKE ?', [`%${MARKER}%`])
      conn.release()
    }
  })

  it('approve: ONE transaction creates active user + links pending; triggers audit create+approve', async () => {
    actor.session = REVIEWER()
    const email = `${MARKER.toLowerCase()}-a1@alpha.test`
    const id = await insertPending(email, `${MARKER} Approve One`, null) // role fallback

    const result = await service.approveRegistration({ id, review_notes: 'welcome' })
    expect(result.success).toBe(true)
    if (!result.success) return
    const userId = result.data.id

    expect(result.data.status).toBe('active')
    expect(result.data.role.name).toBe('Read')

    const [pending] = await q('SELECT * FROM pending_registrations WHERE id = ?', [id])
    expect(pending.status).toBe('approved')
    expect(pending.promoted_to_user_id).toBe(userId)
    expect(pending.reviewed_by_id).toBe(operatorId)
    expect(pending.review_notes).toBe('welcome')
    expect(pending.reviewed_at).toBeInstanceOf(Date)

    expect(await auditActions('pending_registrations', id)).toContain('approve')
    expect(await auditActions('users', userId)).toContain('create')
  })

  it('approve keeps a valid non-Admin proposed role (legacy import contract)', async () => {
    actor.session = REVIEWER()
    const email = `${MARKER.toLowerCase()}-a2@alpha.test`
    const id = await insertPending(email, `${MARKER} Approve Two`, EDITOR_ROLE)

    const result = await service.approveRegistration({ id })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.role.name).toBe('Editor')
  })

  it('approve NEVER honors a proposed ADMIN role (privilege-escalation guard)', async () => {
    actor.session = REVIEWER()
    const email = `${MARKER.toLowerCase()}-a2b@alpha.test`
    // Legacy/tampered row proposes Admin — approval must downgrade to least-privilege Read.
    const id = await insertPending(email, `${MARKER} Approve Two B`, ADMIN_ROLE)

    const result = await service.approveRegistration({ id })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.role.name).toBe('Read')
  })

  it('double approve → INVALID_STATE, no second user', async () => {
    actor.session = REVIEWER()
    const email = `${MARKER.toLowerCase()}-a3@alpha.test`
    const id = await insertPending(email, `${MARKER} Approve Three`, READ_ROLE)

    const first = await service.approveRegistration({ id })
    expect(first.success).toBe(true)

    const second = await service.approveRegistration({ id })
    expect(second.success).toBe(false)
    if (!second.success) {
      expect(second.error.code).toBe('INVALID_STATE')
    }
    const rows = await q('SELECT id FROM users WHERE email = ?', [email])
    expect(rows).toHaveLength(1)
  })

  it('approve with an existing users email → ALREADY_EXISTS (field email), pending untouched', async () => {
    actor.session = REVIEWER()
    const email = `${MARKER.toLowerCase()}-dup@alpha.test`
    // blocking users row FIRST (direct insert, fixture ctx)
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase5-fixture'"
    )
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [randomUUID(), `${MARKER} Blocker`, email, READ_ROLE, 'active']
    )
    const id = await insertPending(email, `${MARKER} Approve Dup`, READ_ROLE)

    const result = await service.approveRegistration({ id })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.code).toBe('ALREADY_EXISTS')
      expect(result.error.field).toBe('email')
    }
    const [pending] = await q('SELECT status FROM pending_registrations WHERE id = ?', [id])
    expect(pending.status).toBe('pending')
    const created = await q('SELECT id FROM users WHERE full_name = ?', [`${MARKER} Approve Dup`])
    expect(created).toHaveLength(0)
  })

  it('reject requires review_notes (contract), stamps reviewer + audit reject, no user row', async () => {
    actor.session = REVIEWER()
    const email = `${MARKER.toLowerCase()}-r1@alpha.test`
    const id = await insertPending(email, `${MARKER} Reject One`, null)

    const missing = await service.rejectRegistration({ id })
    expect(missing.success).toBe(false)
    if (!missing.success) {
      expect(missing.error.code).toBe('VALIDATION_ERROR')
      expect(missing.error.field).toBe('review_notes')
    }

    const ok = await service.rejectRegistration({ id, review_notes: '  no fit  ' })
    expect(ok.success).toBe(true)

    const [pending] = await q('SELECT * FROM pending_registrations WHERE id = ?', [id])
    expect(pending.status).toBe('rejected')
    expect(pending.review_notes).toBe('no fit') // trimmed by the schema
    expect(pending.reviewed_by_id).toBe(operatorId)
    expect(pending.promoted_to_user_id).toBeNull()
    expect(await auditActions('pending_registrations', id)).toContain('reject')

    const users = await q('SELECT id FROM users WHERE email = ?', [email])
    expect(users).toHaveLength(0)
  })

  it('rejecting an approved row → INVALID_STATE (reason not needed to prove state)', async () => {
    actor.session = REVIEWER()
    const email = `${MARKER.toLowerCase()}-r2@alpha.test`
    const id = await insertPending(email, `${MARKER} Reject Two`, READ_ROLE)
    await service.approveRegistration({ id })

    const result = await service.rejectRegistration({ id, review_notes: 'too late' })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.code).toBe('INVALID_STATE')
  })

  it('listPending: pending-only, search filter and cursor pagination work', async () => {
    actor.session = REVIEWER()
    const e1 = `${MARKER.toLowerCase()}-l1@alpha.test`
    const e2 = `${MARKER.toLowerCase()}-l2@alpha.test`
    const id1 = await insertPending(e1, `${MARKER} Listable One`, null)
    const id2 = await insertPending(e2, `${MARKER} Listable Two`, null)

    const list = await service.listPending({ search: 'Listable' }, {})
    expect(list.success).toBe(true)
    if (!list.success) return
    const ids = list.data.data.map((r) => r.id).sort()
    expect(ids).toEqual(expect.arrayContaining([id1, id2]))
    expect(list.data.data.every((r) => r.status === 'pending')).toBe(true)

    const page1 = await service.listPending({ search: 'Listable' }, { limit: 1 })
    expect(page1.success).toBe(true)
    if (!page1.success) return
    expect(page1.data.data).toHaveLength(1)
    expect(page1.data.hasNextPage).toBe(true)
    expect(page1.data.nextCursor).toBeTruthy()

    const page2 = await service.listPending(
      { search: 'Listable' },
      { limit: 1, cursor: page1.data.nextCursor! }
    )
    expect(page2.success).toBe(true)
    if (!page2.success) return
    expect(page2.data.hasPreviousPage).toBe(true)
  })

  it('least privilege: approvals.review missing → FORBIDDEN on list and approve', async () => {
    actor.session = READ_ONLY()
    const list = await service.listPending({}, {})
    expect(list.success).toBe(false)
    if (!list.success) expect(list.error.code).toBe('FORBIDDEN')

    const approve = await service.approveRegistration({ id: randomUUID() })
    expect(approve.success).toBe(false)
    if (!approve.success) expect(approve.error.code).toBe('FORBIDDEN')
  })

  it('no session → UNAUTHORIZED everywhere', async () => {
    actor.session = null
    const list = await service.listPending({}, {})
    expect(list.success).toBe(false)
    if (!list.success) expect(list.error.code).toBe('UNAUTHORIZED')
    const reject = await service.rejectRegistration({ id: randomUUID(), review_notes: 'x' })
    expect(reject.success).toBe(false)
    if (!reject.success) expect(reject.error.code).toBe('UNAUTHORIZED')
  })
})
