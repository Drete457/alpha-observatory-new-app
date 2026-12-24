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
const MARKER = 'ZZP6SVC'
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
      'x-forwarded-for': '203.0.113.20',
      'user-agent': 'phase6-activity-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('activity flow (live app_db, Phase 6)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let service: typeof import('@/features/activities/services/activity.service')
  let operatorId = ''
  let typeId = ''

  const OPS = (perms: string[]) =>
    ({ userId: operatorId, roleId: READ_ROLE, status: 'active', permissions: perms }) as never

  const ACTOR = () =>
    OPS(['activities.read', 'activities.write', 'activities.delete', 'settings.manage'])
  const EDITOR = () => OPS(['activities.read', 'activities.write']) // no delete, no types
  const READ_ONLY = () => OPS(['activities.read'])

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

  /** Direct activity row insert (fixture style: explicit NULL audit ctx). */
  async function insertActivity(
    title: string,
    activityDate: Date,
    activityTypeId = typeId
  ): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase6-fixture'"
    )
    await conn.execute(
      'INSERT INTO activities (id, activity_type_id, activity_date, title) VALUES (?, ?, ?, ?)',
      [id, activityTypeId, activityDate, title]
    )
    return id
  }

  async function insertUser(fullName: string, email: string): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase6-fixture'"
    )
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, fullName, email, READ_ROLE, 'active']
    )
    return id
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    const client = await import('@/server/db/client')
    service = await import('@/features/activities/services/activity.service')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    // cleanup leftovers of interrupted runs (audit rows stay — append-only)
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase6-cleanup'"
    )
    await conn.execute(
      'DELETE FROM activity_participants WHERE activity_id IN (SELECT id FROM activities WHERE title LIKE ?)',
      [`%${MARKER}%`]
    )
    await conn.execute('DELETE FROM activities WHERE title LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM activity_types WHERE name LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])

    // operator + a fixture type (the catalog is seeded, but this keeps the tests
    // independent of which seed rows exist)
    operatorId = await insertUser(`P6 ${MARKER} Operator`, `${MARKER.toLowerCase()}-op@alpha.test`)
    typeId = await insertUserThenType()
  })

  /** Create the fixture activity type via the ADMIN service path (also exercises create). */
  async function insertUserThenType(): Promise<string> {
    actor.session = ACTOR()
    const result = await service.createActivityType({
      name: `${MARKER} Type`,
      description: 'phase 6 fixture',
      is_active: true,
    })
    if (!result.success) throw new Error(`fixture type failed: ${result.error.message}`)
    return result.data.id
  }

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase6-cleanup'"
      )
      await conn.execute(
        'DELETE FROM activity_participants WHERE activity_id IN (SELECT id FROM activities WHERE title LIKE ?)',
        [`%${MARKER}%`]
      )
      await conn.execute('DELETE FROM activities WHERE title LIKE ?', [`%${MARKER}%`])
      // fixture type stays undeletable while its activities exist → delete after them
      await conn.execute('DELETE FROM activity_types WHERE name LIKE ?', [`%${MARKER}%`])
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
      conn.release()
    }
  })

  // -------------------------------------------------------------------------
  // activities CRUD + audit triggers
  // -------------------------------------------------------------------------

  it('create activity: audited (trigger) + DTO carries type name and count 0', async () => {
    actor.session = ACTOR()
    const result = await service.createActivity({
      activity_type_id: typeId,
      activity_date: '2026-06-01T18:00:00.000Z',
      title: `${MARKER} Create`,
      notes: 'hello',
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.activity_type.name).toBe(`${MARKER} Type`)
    expect(result.data.participants_count).toBe(0)
    expect(await auditActions('activities', result.data.id)).toContain('create')

    // cleanup this row (direct — service delete needs a separate test scenario)
    await conn.execute('DELETE FROM activities WHERE id = ?', [result.data.id])
  })

  it('create with unknown type → VALIDATION_ERROR (friendly pre-check)', async () => {
    actor.session = ACTOR()
    const result = await service.createActivity({
      activity_type_id: randomUUID(),
      activity_date: '2026-06-01T18:00:00.000Z',
      title: `${MARKER} BadType`,
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.code).toBe('VALIDATION_ERROR')
      expect(result.error.field).toBe('activity_type_id')
    }
  })

  it('create with INACTIVE type → INVALID_STATE', async () => {
    actor.session = ACTOR()
    const created = await service.createActivityType({
      name: `${MARKER} Inactive`,
      is_active: false,
    })
    expect(created.success).toBe(true)
    if (!created.success) return
    const result = await service.createActivity({
      activity_type_id: created.data.id,
      activity_date: '2026-06-01T18:00:00.000Z',
      title: `${MARKER} WithInactiveType`,
    })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.code).toBe('INVALID_STATE')
    await conn.execute('DELETE FROM activity_types WHERE id = ?', [created.data.id])
  })

  it('update activity: partial patch + audited update', async () => {
    actor.session = ACTOR()
    const id = await insertActivity(`${MARKER} UpdateMe`, new Date('2026-06-02T10:00:00Z'))
    const result = await service.updateActivity({ id, title: `${MARKER} Updated`, notes: null })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.title).toBe(`${MARKER} Updated`)
      expect(result.data.notes).toBeNull()
    }
    expect(await auditActions('activities', id)).toContain('update')
  })

  it('soft delete: row leaves the list but stays in the table; audit update fired', async () => {
    actor.session = ACTOR()
    const id = await insertActivity(`${MARKER} SoftDelete`, new Date('2026-06-03T10:00:00Z'))

    const result = await service.deleteActivity({ id })
    expect(result.success).toBe(true)

    const [row] = await q('SELECT deleted_at, deleted_by_id FROM activities WHERE id = ?', [id])
    expect(row.deleted_at).toBeInstanceOf(Date)
    expect(row.deleted_by_id).toBe(operatorId)

    // excluded from the list (list query pins deleted_at IS NULL)
    const page = await service.listActivities({}, {})
    expect(page.success).toBe(true)
    if (page.success) {
      expect(page.data.data.some((a) => a.id === id)).toBe(false)
    }
    expect(await auditActions('activities', id)).toContain('update')
  })

  it('delete without activities.delete → FORBIDDEN', async () => {
    actor.session = EDITOR()
    const id = await insertActivity(`${MARKER} ForbiddenDelete`, new Date('2026-06-04T10:00:00Z'))
    const result = await service.deleteActivity({ id })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.code).toBe('FORBIDDEN')
  })

  it('filters by type, date range and search; cursor pages carry nextCursor', async () => {
    actor.session = ACTOR()
    await insertActivity(`${MARKER} Filter Alpha`, new Date('2026-07-01T12:00:00Z'))
    await insertActivity(`${MARKER} Filter Beta`, new Date('2026-07-10T12:00:00Z'))

    const range = await service.listActivities(
      { date_from: '2026-07-05', date_to: '2026-07-31' },
      {}
    )
    expect(range.success).toBe(true)
    if (range.success) {
      const titles = range.data.data.map((a) => a.title)
      expect(titles).toContain(`${MARKER} Filter Beta`)
      expect(titles).not.toContain(`${MARKER} Filter Alpha`)
    }

    const search = await service.listActivities({ search: 'Filter Alpha' }, {})
    expect(search.success).toBe(true)
    if (search.success) {
      expect(search.data.data.every((a) => a.title.includes('Filter Alpha'))).toBe(true)
    }

    const byType = await service.listActivities({ activity_type_id: typeId }, { limit: 1 })
    expect(byType.success).toBe(true)
    if (byType.success) {
      expect(byType.data.data).toHaveLength(1)
      expect(byType.data.hasNextPage).toBe(true)
      expect(byType.data.nextCursor).toBeTruthy()
      const second = await service.listActivities(
        { activity_type_id: typeId },
        { limit: 1, cursor: byType.data.nextCursor ?? undefined }
      )
      expect(second.success).toBe(true)
      if (second.success) {
        expect(second.data.data[0].id).not.toBe(byType.data.data[0].id)
      }
    }
  })

  it('add + remove participant with audit rows; duplicate pair → ALREADY_EXISTS', async () => {
    actor.session = ACTOR()
    const activityId = await insertActivity(`${MARKER} Roster`, new Date('2026-06-05T10:00:00Z'))
    const userId = await insertUser(
      `${MARKER} Participant`,
      `${MARKER.toLowerCase()}-p1@alpha.test`
    )

    const added = await service.addParticipant({
      activity_id: activityId,
      user_id: userId,
      attended_at: '2026-06-05',
    })
    expect(added.success).toBe(true)
    if (added.success) {
      expect(added.data.user.full_name).toBe(`${MARKER} Participant`)
      expect(await auditActions('activity_participants', added.data.id)).toContain('create')
    }

    const dup = await service.addParticipant({ activity_id: activityId, user_id: userId })
    expect(dup.success).toBe(false)
    if (!dup.success) expect(dup.error.code).toBe('ALREADY_EXISTS')

    // count flows into the activity DTO
    const detail = await service.getActivityDetail(activityId)
    expect(detail.success).toBe(true)
    if (detail.success) expect(detail.data.participants_count).toBe(1)

    const removed = await service.removeParticipant({
      activity_id: activityId,
      user_id: userId,
    })
    expect(removed.success).toBe(true)

    const again = await service.removeParticipant({
      activity_id: activityId,
      user_id: userId,
    })
    expect(again.success).toBe(false)
    if (!again.success) expect(again.error.code).toBe('NOT_FOUND')
  })

  it('participant RBAC: read-only user forbidden from add/remove', async () => {
    actor.session = READ_ONLY()
    const result = await service.addParticipant({
      activity_id: typeId,
      user_id: operatorId,
    })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.code).toBe('FORBIDDEN')
  })

  it('type catalog: editor may read but not create/update/delete', async () => {
    actor.session = EDITOR()
    const list = await service.listActivityTypes()
    expect(list.success).toBe(true)
    if (list.success) {
      expect(list.data.some((t) => t.id === typeId)).toBe(true)
    }
    const create = await service.createActivityType({ name: `${MARKER} EditorType` })
    expect(create.success).toBe(false)
    if (!create.success) expect(create.error.code).toBe('FORBIDDEN')
  })

  it('duplicate type name → ALREADY_EXISTS (field name)', async () => {
    actor.session = ACTOR()
    const dup = await service.createActivityType({ name: `${MARKER} Type` })
    expect(dup.success).toBe(false)
    if (!dup.success) {
      expect(dup.error.code).toBe('ALREADY_EXISTS')
      expect(dup.error.field).toBe('name')
    }
  })

  it('delete type in use → INVALID_STATE (RESTRICT backstop); unused deletes with audit', async () => {
    actor.session = ACTOR()
    const inUse = await service.deleteActivityType({ id: typeId })
    expect(inUse.success).toBe(false)
    if (!inUse.success) expect(inUse.error.code).toBe('INVALID_STATE')

    const spare = await service.createActivityType({ name: `${MARKER} Spare` })
    expect(spare.success).toBe(true)
    if (!spare.success) return
    const del = await service.deleteActivityType({ id: spare.data.id })
    expect(del.success).toBe(true)
    expect(await auditActions('activity_types', spare.data.id)).toContain('delete')
  })

  it('toggle type active → audited update; inactive type still lists', async () => {
    actor.session = ACTOR()
    const created = await service.createActivityType({ name: `${MARKER} Toggle` })
    expect(created.success).toBe(true)
    if (!created.success) return
    const updated = await service.updateActivityType({
      id: created.data.id,
      is_active: false,
    })
    expect(updated.success).toBe(true)
    if (updated.success) expect(updated.data.is_active).toBe(false)
    expect(await auditActions('activity_types', created.data.id)).toContain('update')

    const list = await service.listActivityTypes()
    expect(list.success).toBe(true)
    if (list.success) {
      expect(list.data.some((t) => t.id === created.data.id && !t.is_active)).toBe(true)
    }
    await conn.execute('DELETE FROM activity_types WHERE id = ?', [created.data.id])
  })
})
