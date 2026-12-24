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
const MARKER = 'ZZP7SVC'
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
      'x-forwarded-for': '203.0.113.21',
      'user-agent': 'phase7-reception-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('reception flow (live app_db, Phase 7)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let service: typeof import('@/features/reception/services/reception.service')
  let operatorId = ''
  let colleagueId = ''

  const OPS = (perms: string[]) =>
    ({ userId: operatorId, roleId: READ_ROLE, status: 'active', permissions: perms }) as never

  const WRITER = () => OPS(['reception.read', 'reception.write'])
  const READ_ONLY = () => OPS(['reception.read'])

  async function q(sqlText: string, params: unknown[] = []) {
    const [rows] = await conn.execute(sqlText, params as never[])
    return rows as Array<Record<string, unknown>>
  }

  async function auditActions(entityType: string, entityId: string): Promise<string[]> {
    const rows = await q(
      'SELECT action FROM audit_logs WHERE entity_type = ? AND entity_id = ? ORDER BY occurred_at',
      [entityType, entityId]
    )
    return rows.map((r) => String(r.action))
  }

  async function insertUser(fullName: string, email: string): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase7-fixture'"
    )
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, fullName, email, READ_ROLE, 'active']
    )
    return id
  }

  /** Direct entry fixture (audit ctx explicit NULL — fixture style). */
  async function insertEntry(opts: {
    entryDate: Date
    userId?: string | null
    visitorName?: string | null
    purpose?: string | null
    notes?: string | null
  }): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase7-fixture'"
    )
    await conn.execute(
      'INSERT INTO reception_entries (id, entry_date, user_id, visitor_name, purpose, notes, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        opts.entryDate,
        opts.userId ?? null,
        opts.visitorName ?? null,
        opts.purpose ?? null,
        opts.notes ?? null,
        operatorId,
      ]
    )
    return id
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    const client = await import('@/server/db/client')
    service = await import('@/features/reception/services/reception.service')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    // cleanup leftovers of interrupted runs (audit rows stay — append-only)
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase7-cleanup'"
    )
    await conn.execute('DELETE FROM reception_entries WHERE visitor_name LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM reception_entries WHERE notes LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])

    operatorId = await insertUser(`P7 ${MARKER} Operator`, `${MARKER.toLowerCase()}-op@alpha.test`)
    colleagueId = await insertUser(`${MARKER} Colleague`, `${MARKER.toLowerCase()}-col@alpha.test`)
  })

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase7-cleanup'"
      )
      await conn.execute('DELETE FROM reception_entries WHERE visitor_name LIKE ?', [`%${MARKER}%`])
      await conn.execute('DELETE FROM reception_entries WHERE notes LIKE ?', [`%${MARKER}%`])
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
      conn.release()
    }
  })

  it('create with registered user: trigger audit + DTO user/created_by resolved', async () => {
    actor.session = WRITER()
    const result = await service.createReceptionEntry({
      entry_date: '2026-07-02T14:30:00.000Z',
      user_id: colleagueId,
      purpose: `${MARKER} sync meeting`,
      notes: `${MARKER} notes-user`,
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.user?.full_name).toBe(`${MARKER} Colleague`)
    expect(result.data.created_by.full_name).toBe(`P7 ${MARKER} Operator`)
    expect(result.data.visitor_name).toBeNull()
    expect(result.data.entry_date).toBe('2026-07-02T14:30:00.000Z')

    const rows = await q('SELECT created_by_id FROM reception_entries WHERE id = ?', [
      result.data.id,
    ])
    expect(rows[0]?.created_by_id).toBe(operatorId)
    expect(await auditActions('reception_entries', result.data.id)).toContain('create')
  })

  it('create with visitor only: user null, visitor_name stored', async () => {
    actor.session = WRITER()
    const result = await service.createReceptionEntry({
      entry_date: '2026-07-02T15:00:00.000Z',
      visitor_name: `${MARKER} Visitor Vera`,
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.user).toBeNull()
    expect(result.data.visitor_name).toBe(`${MARKER} Visitor Vera`)
  })

  it("datetime-local 'YYYY-MM-DDTHH:mm' normalizes to UTC seconds on write", async () => {
    actor.session = WRITER()
    const result = await service.createReceptionEntry({
      entry_date: '2026-07-03T09:15',
      visitor_name: `${MARKER} LocalFmt`,
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.entry_date).toBe('2026-07-03T09:15:00.000Z')
  })

  it('create without user_id AND visitor_name → VALIDATION_ERROR on visitor_name, no row', async () => {
    actor.session = WRITER()
    const result = await service.createReceptionEntry({
      entry_date: '2026-07-02T16:00:00.000Z',
    })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.code).toBe('VALIDATION_ERROR')
    expect(result.error.message).toBe('Either user or visitor name is required')
    expect(result.error.field).toBe('visitor_name')
  })

  it('create with empty-string identity → same contract error (normalize before refine)', async () => {
    actor.session = WRITER()
    const result = await service.createReceptionEntry({
      entry_date: '2026-07-02T16:00:00.000Z',
      user_id: '',
      visitor_name: '',
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(result.error.message).toBe('Either user or visitor name is required')
  })

  it('create with unknown user_id → VALIDATION_ERROR field user_id (SET NULL FK pre-checked)', async () => {
    actor.session = WRITER()
    const result = await service.createReceptionEntry({
      entry_date: '2026-07-02T16:00:00.000Z',
      user_id: randomUUID(),
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.code).toBe('VALIDATION_ERROR')
      expect(result.error.field).toBe('user_id')
    }
  })

  it('filters by date range (inclusive both ends) and search; cursor pages advance by date', async () => {
    actor.session = WRITER()
    await insertEntry({
      entryDate: new Date('2026-01-10T12:00:00.000Z'),
      visitorName: `${MARKER} Early`,
    })
    await insertEntry({
      entryDate: new Date('2026-11-20T12:00:00.000Z'),
      visitorName: `${MARKER} Late`,
      purpose: `${MARKER} delivery`,
    })
    // exactly-on-boundary entry: gte/lte must INCLUDE it (inclusive range)
    await insertEntry({
      entryDate: new Date('2026-06-01T00:00:00.000Z'),
      visitorName: `${MARKER} Boundary`,
    })

    const range = await service.listReceptionEntries(
      { date_from: '2026-06-01', date_to: '2026-12-31' },
      {}
    )
    expect(range.success).toBe(true)
    if (range.success) {
      const names = range.data.data.map((e) => e.visitor_name)
      expect(names).toContain(`${MARKER} Late`)
      expect(names).toContain(`${MARKER} Boundary`) // inclusive lower bound
      expect(names).not.toContain(`${MARKER} Early`)
    }

    const search = await service.listReceptionEntries({ search: 'delivery' }, {})
    expect(search.success).toBe(true)
    if (search.success) {
      expect(search.data.data.every((e) => e.purpose?.includes('delivery'))).toBe(true)
    }

    const all = await service.listReceptionEntries({ search: MARKER }, {})
    expect(all.success).toBe(true)
    if (!all.success) return
    const markerIds = all.data.data.map((e) => e.id)
    expect(markerIds.length).toBeGreaterThanOrEqual(3)

    const p1 = await service.listReceptionEntries({ search: MARKER }, { limit: 2 })
    expect(p1.success).toBe(true)
    if (!p1.success) return
    expect(p1.data.data).toHaveLength(2)
    expect(p1.data.hasNextPage).toBe(true)
    expect(p1.data.nextCursor).toBeTruthy()
    // descending entry_date (with the timezone-correct escape) — Late before Early
    expect(p1.data.data[0]!.visitor_name).toBe(`${MARKER} Late`)

    const p2 = await service.listReceptionEntries(
      { search: MARKER },
      { limit: 2, cursor: p1.data.nextCursor ?? undefined }
    )
    expect(p2.success).toBe(true)
    if (!p2.success) return
    expect(p2.data.data[0]!.id).not.toBe(p1.data.data[0]!.id)
    expect(p2.data.data.map((e) => e.id)).not.toContain(p1.data.data[0]!.id)
    expect(p2.data.hasPreviousPage).toBe(true)
  })

  it('user_id filter narrows to the collaborator entries', async () => {
    actor.session = WRITER()
    await insertEntry({
      entryDate: new Date('2026-08-01T09:00:00.000Z'),
      userId: colleagueId,
      notes: `${MARKER} userfilter-hit`,
    })
    const result = await service.listReceptionEntries({ user_id: colleagueId }, {})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.data.length).toBeGreaterThan(0)
      expect(result.data.data.every((e) => e.user?.id === colleagueId)).toBe(true)
    }
  })

  // -------------------------------------------------------------------------
  // detail + RBAC
  // -------------------------------------------------------------------------

  it('detail resolves; unknown id → NOT_FOUND', async () => {
    actor.session = WRITER()
    const created = await service.createReceptionEntry({
      entry_date: '2026-07-04T08:00:00.000Z',
      visitor_name: `${MARKER} Detail`,
    })
    expect(created.success).toBe(true)
    if (!created.success) return
    const detail = await service.getReceptionDetail(created.data.id)
    expect(detail.success).toBe(true)
    if (detail.success) expect(detail.data.visitor_name).toBe(`${MARKER} Detail`)

    const missing = await service.getReceptionDetail(randomUUID())
    expect(missing.success).toBe(false)
    if (!missing.success) expect(missing.error.code).toBe('NOT_FOUND')
  })

  it('least privilege: read-only cannot create; no reception.read cannot list', async () => {
    actor.session = READ_ONLY()
    const denied = await service.createReceptionEntry({
      entry_date: '2026-07-05T08:00:00.000Z',
      visitor_name: `${MARKER} Forbidden`,
    })
    expect(denied.success).toBe(false)
    if (!denied.success) expect(denied.error.code).toBe('FORBIDDEN')
    const rows = await q('SELECT id FROM reception_entries WHERE visitor_name = ?', [
      `${MARKER} Forbidden`,
    ])
    expect(rows).toHaveLength(0)

    actor.session = OPS(['profile.self']) // no reception.read
    const list = await service.listReceptionEntries({}, {})
    expect(list.success).toBe(false)
    if (!list.success) expect(list.error.code).toBe('FORBIDDEN')
  })

  it('no session → UNAUTHORIZED everywhere', async () => {
    actor.session = null
    const list = await service.listReceptionEntries({}, {})
    expect(list.success).toBe(false)
    if (!list.success) expect(list.error.code).toBe('UNAUTHORIZED')
    const create = await service.createReceptionEntry({
      entry_date: '2026-07-05T08:00:00.000Z',
      visitor_name: `${MARKER} Anonymous`,
    })
    expect(create.success).toBe(false)
    if (!create.success) expect(create.error.code).toBe('UNAUTHORIZED')
  })
})
