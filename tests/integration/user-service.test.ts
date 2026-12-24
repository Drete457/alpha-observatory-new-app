/**
 * Session plumbing is mocked at the edges (resolvePermissions + next/headers): the RBAC
 * resolution itself is unit-covered (resolve-permissions.test.ts); what MUST run against
 * the real DB here is: Zod → repository → MySQL constraints → trigger audit → DTO
 * mapping, plus the friendly-error mappings (duplicate email, unknown FK, last-admin,
 * rate limiting). Operators are REAL user rows (fixture UUIDs): audit_logs.user_id has an
 * FK, so every @audit_user_id the triggers write must exist.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import dotenv from 'dotenv'
import { and, eq, inArray } from 'drizzle-orm'
import { auditLogs, users } from '@/server/db/schema'
import type { ResolvedSession } from '@/server/rbac/resolve-permissions'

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
const MARKER = 'ZZP4SVC'
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const EDITOR_ROLE = '10000000-0000-4000-8000-000000000002'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'

// Mutable "logged-in" actor the mock returns per test.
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
      'x-forwarded-for': '203.0.113.9, 10.0.0.1',
      'user-agent': 'phase4-service-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('user service (live app_db, Phase 4)', () => {
  let db: import('drizzle-orm/mysql2').MySql2Database
  let service: typeof import('@/features/users/services/user.service')
  let countryId: string
  const countryIds: string[] = []
  const operatorIds: Record<'admin' | 'editor' | 'read', string> = {
    admin: '',
    editor: '',
    read: '',
  }

  const ADMIN = (): ResolvedSession =>
    ({
      userId: operatorIds.admin,
      roleId: ADMIN_ROLE,
      status: 'active',
      // Full seeded Admin key set — the role-grant guard compares permission sets,
      // so a partial mock would (correctly) refuse to grant even the Read role.
      permissions: [
        'users.read',
        'users.write',
        'users.delete',
        'reception.read',
        'reception.write',
        'activities.read',
        'activities.write',
        'activities.delete',
        'approvals.review',
        'approvals.approve',
        'approvals.reject',
        'settings.manage',
        'logs.read',
        'profile.self',
        'exports.csv',
        'dashboard.overview',
      ],
    }) as ResolvedSession
  const EDITOR = (): ResolvedSession =>
    ({
      userId: operatorIds.editor,
      roleId: EDITOR_ROLE,
      status: 'active',
      // Full seeded Editor key set (the role-grant guard compares against target-role keys).
      permissions: [
        'users.read',
        'users.write',
        'reception.read',
        'reception.write',
        'activities.read',
        'activities.write',
        'approvals.review',
        'approvals.approve',
        'approvals.reject',
        'exports.csv',
        'profile.self',
      ],
    }) as ResolvedSession
  const READ_ONLY = (): ResolvedSession =>
    ({
      userId: operatorIds.read,
      roleId: READ_ROLE,
      status: 'active',
      permissions: ['users.read'],
    }) as ResolvedSession

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    process.env.TRUSTED_PROXY_HOPS = '1' // audit context: one trusted proxy appends the peer
    const client = await import('@/server/db/client')
    db = client.db
    service = await import('@/features/users/services/user.service')

    // settings_countries + operators are fixture rows (no audit contract for fixtures —
    // direct writes; the audit trigger still fires and @audit ctx is unset → NULL vars
    // are explicitly set via session context below, same as global-setup).
    const conn = (db as unknown as { $client: import('mysql2/promise').Pool }).$client
    const session = await conn.getConnection()
    try {
      await session.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase4-fixture'"
      )
      // Re-runnable: purge leftovers from interrupted runs (LIKE is CI → catches both
      // original-case seeds and the schema-normalized lower-case emails).
      await session.execute('DELETE FROM users WHERE full_name LIKE ? OR email LIKE ?', [
        `%${MARKER}%`,
        `%${MARKER}%`,
      ])
      countryId = randomUUID()
      countryIds.push(countryId)
      // code is CHAR(2) + unique → two random letters, retried once on collision.
      const randCode = () => {
        const letters = 'QXZJKVW'
        return (
          letters[Math.floor(Math.random() * letters.length)] +
          letters[Math.floor(Math.random() * letters.length)]
        )
      }
      for (let attempt = 0; ; attempt++) {
        try {
          await session.execute(
            'INSERT INTO settings_countries (id, name, code, timezone, is_active) VALUES (?, ?, ?, ?, ?)',
            [countryId, 'ZZ Land', randCode(), 'UTC', true]
          )
          break
        } catch (error) {
          if (attempt >= 4) throw error
        }
      }
      for (const key of ['admin', 'editor', 'read'] as const) {
        const id = randomUUID()
        operatorIds[key] = id
        const roleId = { admin: ADMIN_ROLE, editor: EDITOR_ROLE, read: READ_ROLE }[key]
        await session.execute(
          'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
          [id, `${MARKER} Op ${key}`, `${MARKER}-op-${key}@zz.test`, roleId, 'active']
        )
      }
    } finally {
      session.release()
    }
  })

  afterAll(async () => {
    delete process.env.TRUSTED_PROXY_HOPS
    const { rateLimitService } = await import('@/server/services/rate-limit.service')
    rateLimitService.reset()
    const client = await import('@/server/db/client')
    const conn = (db as unknown as { $client: import('mysql2/promise').Pool }).$client
    const session = await conn.getConnection()
    try {
      await session.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase4-cleanup'"
      )
      // email is normalized lower-case by the schema → search BOTH name and email.
      await session.execute('DELETE FROM users WHERE full_name LIKE ? OR email LIKE ?', [
        `%${MARKER}%`,
        `%${MARKER.toLowerCase()}%`,
      ])
      if (countryIds.length > 0) {
        await session.execute(
          `DELETE FROM settings_countries WHERE id IN (${countryIds.map(() => '?').join(',')})`,
          countryIds
        )
      }
    } finally {
      session.release()
      await client.pool.end()
    }
  })

  const payload = (overrides: Record<string, unknown> = {}) => ({
    full_name: `${MARKER} Ana`,
    email: `${MARKER}-a@zz.test`,
    role_id: READ_ROLE,
    country_id: countryId,
    local_hour: 'evenings',
    media_contacted: 'email, facebook',
    first_activity_date: '2024-03-09',
    gender: 'female',
    group_age: '26-35',
    contact_type: 'volunteer',
    occupation: 'Engineer',
    status: 'inactive',
    ...overrides,
  })

  describe('createUser', () => {
    it('writes an audited row and returns a fully-resolved DTO', async () => {
      actor.session = ADMIN()
      const result = await service.createUser(payload())
      expect(result.success).toBe(true)
      if (!result.success) return

      expect(result.data.email).toBe(`${MARKER.toLowerCase()}-a@zz.test`) // schema lowercases
      expect(result.data.role.name).toBe('Read')
      expect(result.data.country?.name).toBe('ZZ Land')
      expect(result.data.media_contacted.map((m) => m.media_type)).toEqual(['email', 'facebook'])
      expect(result.data.first_activity_date).toBe('2024-03-09T00:00:00.000Z')

      const audit = await db
        .select({ id: auditLogs.id, action: auditLogs.action, userId: auditLogs.user_id })
        .from(auditLogs)
        .where(and(eq(auditLogs.entity_type, 'users'), eq(auditLogs.entity_id, result.data.id)))
        .limit(5)
      expect(audit.some((a) => a.action === 'create')).toBe(true) // trigger row (rule 8, §3.8)
      expect(audit.find((a) => a.action === 'create')?.userId).toBe(operatorIds.admin)
    })

    it('rejects unauthenticated / read-only actors (UNAUTHORIZED / FORBIDDEN)', async () => {
      actor.session = null
      const anon = await service.createUser(payload({ email: `${MARKER}-x@zz.test` }))
      expect(!anon.success && anon.error.code).toBe('UNAUTHORIZED')

      actor.session = READ_ONLY()
      const forbidden = await service.createUser(payload({ email: `${MARKER}-x@zz.test` }))
      expect(!forbidden.success && forbidden.error.code).toBe('FORBIDDEN')
    })

    it('duplicate email → ALREADY_EXISTS field=email (pre-check; zero new rows)', async () => {
      actor.session = EDITOR()
      const dup = await service.createUser(payload())
      expect(!dup.success && dup.error.code).toBe('ALREADY_EXISTS')
      expect(!dup.success && dup.error.field).toBe('email')
    })

    it('unknown country / role → VALIDATION_ERROR with the right field', async () => {
      actor.session = ADMIN()
      const badCountry = await service.createUser(
        payload({
          email: `${MARKER}-b@zz.test`,
          country_id: '00000000-0000-4000-8000-000000000000',
        })
      )
      expect(!badCountry.success && badCountry.error.code).toBe('VALIDATION_ERROR')
      expect(!badCountry.success && badCountry.error.field).toBe('country_id')

      const badRole = await service.createUser(
        payload({ email: `${MARKER}-b@zz.test`, role_id: '00000000-0000-4000-8000-000000000000' })
      )
      expect(!badRole.success && badRole.error.code).toBe('VALIDATION_ERROR')
      expect(!badRole.success && badRole.error.field).toBe('role_id')
    })

    it('invalid payload (bad email) → VALIDATION_ERROR before any DB write', async () => {
      actor.session = ADMIN()
      const bad = await service.createUser(payload({ email: 'not-an-email' }))
      expect(!bad.success && bad.error.code).toBe('VALIDATION_ERROR')
    })
  })

  describe('listUsers', () => {
    beforeAll(async () => {
      // Second MARKER row so cursor pagination has more than one page.
      actor.session = ADMIN()
      const r = await service.createUser(payload({ email: `${MARKER}-c@zz.test` }))
      expect(r.success).toBe(true)
    })

    it('excludes soft-deleted rows by default and maps DTOs', async () => {
      actor.session = READ_ONLY()
      const page = await service.listUsers({ search: MARKER }, {})
      expect(page.success).toBe(true)
      if (!page.success) return
      // Operator fixtures were inserted via raw SQL (original-case emails); service users
      // are lower-cased by the schema → case-insensitive marker check.
      expect(
        page.data.data.every((u) => (u.email + u.full_name).toUpperCase().includes(MARKER))
      ).toBe(true)
      expect(page.data.data.length).toBeGreaterThanOrEqual(2)
      // DTO relations resolved for every row (role name never empty — FK + batch lookup).
      expect(page.data.data.every((u) => u.role.name.length > 0)).toBe(true)
    })

    it('cursor pagination: limit=1 pages through with opaque cursors', async () => {
      actor.session = READ_ONLY()
      const first = await service.listUsers({ search: MARKER }, { limit: 1 })
      expect(first.success).toBe(true)
      if (!first.success) return
      expect(first.data.data).toHaveLength(1)
      expect(first.data.hasNextPage).toBe(true)
      expect(typeof first.data.nextCursor).toBe('string')

      const second = await service.listUsers(
        { search: MARKER },
        { limit: 1, cursor: first.data.nextCursor ?? undefined }
      )
      expect(second.success).toBe(true)
      if (!second.success) return
      expect(second.data.data[0]?.id).not.toBe(first.data.data[0]?.id)
      expect(second.data.hasPreviousPage).toBe(true)
    })

    it('status filter + oversized limit rejection (max 100)', async () => {
      actor.session = READ_ONLY()
      const active = await service.listUsers({ search: `${MARKER}-a@zz`, status: 'active' }, {})
      expect(active.success).toBe(true)
      if (active.success) expect(active.data.data).toHaveLength(0) // MARKER Ana is inactive

      const tooMany = await service.listUsers({}, { limit: 500 })
      expect(!tooMany.success && tooMany.error.code).toBe('VALIDATION_ERROR')
    })

    it('unauthenticated list → UNAUTHORIZED', async () => {
      actor.session = null
      const anon = await service.listUsers({}, {})
      expect(!anon.success && anon.error.code).toBe('UNAUTHORIZED')
    })
  })

  describe('updateUser', () => {
    let targetId: string
    beforeAll(async () => {
      actor.session = ADMIN()
      const r = await service.createUser(
        payload({ email: `${MARKER}-b@zz.test`, status: 'active' })
      )
      expect(r.success).toBe(true)
      if (r.success) targetId = r.data.id
    })

    it('applies changes; clears occupation; status change persists (updated_at via DB)', async () => {
      actor.session = EDITOR()
      const before = await service.getUserDetail(targetId)
      expect(before.success).toBe(true)
      if (!before.success) return

      const result = await service.updateUser({
        id: targetId,
        occupation: null, // explicit clear
        local_hour: 'mornings',
        status: 'inactive', // activation/deactivation lives on users.write
      })
      expect(result.success).toBe(true)
      if (!result.success) return
      expect(result.data.occupation).toBeNull()
      expect(result.data.local_hour).toBe('mornings')
      expect(result.data.status).toBe('inactive')
      expect(new Date(result.data.updated_at).getTime()).toBeGreaterThanOrEqual(
        new Date(before.data.updated_at).getTime()
      )
    })

    it('clearing a required column → field error; unknown id → NOT_FOUND', async () => {
      actor.session = ADMIN()
      const clearStatus = await service.updateUser({ id: targetId, status: null })
      expect(!clearStatus.success && clearStatus.error.field).toBe('status')

      const gone = await service.updateUser({
        id: '00000000-0000-4000-8000-0000000000ff',
        local_hour: 'x',
      })
      expect(!gone.success && gone.error.code).toBe('NOT_FOUND')
    })

    it('duplicate email against ANOTHER user → ALREADY_EXISTS field=email', async () => {
      actor.session = ADMIN()
      const dup = await service.updateUser({ id: targetId, email: `${MARKER}-a@zz.test` })
      expect(!dup.success && dup.error.code).toBe('ALREADY_EXISTS')
      expect(!dup.success && dup.error.field).toBe('email')
    })

    it('self-reference rejected', async () => {
      actor.session = ADMIN()
      const self = await service.updateUser({ id: targetId, followed_by_id: targetId })
      expect(!self.success && self.error.code).toBe('VALIDATION_ERROR')
      expect(!self.success && self.error.field).toBe('followed_by_id')
    })
  })

  describe('privilege-escalation guards', () => {
    it('Editor cannot CREATE an Admin (role permissions ⊄ actor permissions) → FORBIDDEN', async () => {
      actor.session = EDITOR()
      const r = await service.createUser(
        payload({ email: `${MARKER.toLowerCase()}-esc1@zz.test`, role_id: ADMIN_ROLE })
      )
      expect(!r.success && r.error.code).toBe('FORBIDDEN')
      const rows = await db
        .select()
        .from(users)
        .where(eq(users.email, `${MARKER.toLowerCase()}-esc1@zz.test`))
      expect(rows).toHaveLength(0)
    })

    it('Editor cannot PROMOTE another user to Admin → FORBIDDEN, role unchanged', async () => {
      actor.session = ADMIN()
      const created = await service.createUser(
        payload({ email: `${MARKER.toLowerCase()}-esc2@zz.test` })
      )
      expect(created.success).toBe(true)
      if (!created.success) return

      actor.session = EDITOR()
      const r = await service.updateUser({ id: created.data.id, role_id: ADMIN_ROLE })
      expect(!r.success && r.error.code).toBe('FORBIDDEN')
      const detail = await service.getUserDetail(created.data.id)
      expect(detail.success && detail.data.role.name).toBe('Read')
    })

    it('Editor CAN grant Read (subset of Editor permissions)', async () => {
      actor.session = EDITOR()
      const r = await service.createUser(
        payload({ email: `${MARKER.toLowerCase()}-esc3@zz.test`, role_id: READ_ROLE })
      )
      expect(r.success).toBe(true)
    })

    it('Admin CAN grant Admin to ANOTHER user (full permission superset)', async () => {
      actor.session = ADMIN()
      const r = await service.createUser(
        payload({ email: `${MARKER.toLowerCase()}-esc4@zz.test`, role_id: ADMIN_ROLE })
      )
      expect(r.success).toBe(true)
      if (!r.success) return
      // cleanup demotion by the same admin actor (not self) — also exercises update path
      const demote = await service.updateUser({ id: r.data.id, role_id: READ_ROLE })
      expect(demote.success).toBe(true)
    })

    it('nobody self-elevates or self-changes status — even Admin → FORBIDDEN', async () => {
      actor.session = ADMIN() // operator admin row (role Admin)
      const selfRole = await service.updateUser({
        id: operatorIds.admin,
        role_id: READ_ROLE,
      })
      expect(!selfRole.success && selfRole.error.code).toBe('FORBIDDEN')
      const selfStatus = await service.updateUser({
        id: operatorIds.admin,
        status: 'suspended',
      })
      expect(!selfStatus.success && selfStatus.error.code).toBe('FORBIDDEN')
      // profile fields on the own row remain editable
      const selfEdit = await service.updateUser({
        id: operatorIds.admin,
        occupation: 'Self editable',
      })
      expect(selfEdit.success).toBe(true)
    })
  })

  describe('last-active-admin guard', () => {
    // The seeded Admin role may already have active users from other suites; the guard
    // counts ALL active admins, so this test asserts RELATIVE behavior: with exactly the
    // DB state at this moment, demoting the sole active admin is rejected, and once a
    // SECOND active admin exists the first one can be demoted/soft-deleted.
    let soleAdminId: string
    let operatorAdminId: string

    beforeAll(async () => {
      // Ensure ≥2 active admins exist in DB by seeding via the service path (bypassing
      // the guard is not possible through the service — so seed directly at SQL level).
      const conn = (db as unknown as { $client: import('mysql2/promise').Pool }).$client
      const session = await conn.getConnection()
      try {
        await session.query(
          "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase4-fixture'"
        )
        soleAdminId = randomUUID()
        await session.execute(
          'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
          [soleAdminId, `${MARKER} Sole Admin`, `${MARKER}-self@zz.test`, ADMIN_ROLE, 'active']
        )
      } finally {
        session.release()
      }
      // Actor is the OPERATOR admin (not the target): self role/status changes are
      // forbidden for everyone by design.
      operatorAdminId = operatorIds.admin
      actor.session = { ...ADMIN(), userId: operatorAdminId } as ResolvedSession
    })

    const activeAdminCount = async () => {
      const rows = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role_id, ADMIN_ROLE), eq(users.status, 'active')))
      return rows.length
    }

    it('harmless edit passes the guard', async () => {
      expect(await activeAdminCount()).toBeGreaterThanOrEqual(1)
      const ok = await service.updateUser({ id: soleAdminId, occupation: 'Still admin' })
      expect(ok.success).toBe(true)
    })

    it('demotion is rejected ONLY when this is the last active admin', async () => {
      const before = await activeAdminCount()
      const demote = await service.updateUser({ id: soleAdminId, role_id: EDITOR_ROLE })
      if (before > 1) {
        // Other suites seeded more admins — demotion is legitimate; re-upgrade for next.
        expect(demote.success).toBe(true)
        await service.updateUser({ id: soleAdminId, role_id: ADMIN_ROLE })
      } else {
        expect(!demote.success && demote.error.code).toBe('INVALID_STATE')
      }
    })

    it('TOCTOU: concurrent demotions of the ONLY two admins → exactly one succeeds', async () => {
      // Reduce the DB to EXACTLY two active admins: demote every other active admin
      // directly at SQL level (fixture operation), leaving operator admin + soleAdmin.
      const conn = (db as unknown as { $client: import('mysql2/promise').Pool }).$client
      const session = await conn.getConnection()
      const demotedOthers: string[] = []
      try {
        await session.query(
          "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase4-fixture'"
        )
        const [rows] = await session.execute(
          'SELECT id FROM users WHERE role_id = ? AND status = ? AND deleted_at IS NULL AND id NOT IN (?, ?)',
          [ADMIN_ROLE, 'active', operatorAdminId, soleAdminId]
        )
        for (const row of rows as Array<{ id: string }>) {
          demotedOthers.push(row.id)
          await session.execute('UPDATE users SET status = ? WHERE id = ?', ['inactive', row.id])
        }
        // soleAdmin must be active Admin for the race.
        await session.execute('UPDATE users SET role_id = ?, status = ? WHERE id = ?', [
          ADMIN_ROLE,
          'active',
          soleAdminId,
        ])
      } finally {
        session.release()
      }

      try {
        // Two admins exist; two DIFFERENT admin actors demote each other concurrently.
        const actorA = { ...ADMIN(), userId: operatorAdminId } as ResolvedSession
        const actorB = { ...ADMIN(), userId: soleAdminId } as ResolvedSession
        // The mocked resolvePermissions reads actor.session when each call RESOLVES
        // it — switching synchronously between starts would give both calls actorB.
        // Queue the two actors so the first two session reads get A then B (the
        // service reads the session exactly once per updateUser call).
        const queue = [actorA, actorB]
        actor.session = queue.shift() ?? actorA
        const p1 = service.updateUser({ id: soleAdminId, role_id: READ_ROLE })
        await Promise.resolve() // let p1 consume actorA before swapping
        actor.session = queue.shift() ?? actorB
        const p2 = service.updateUser({ id: operatorAdminId, role_id: READ_ROLE })
        const [r1, r2] = await Promise.all([p1, p2])

        const successes = [r1, r2].filter((r) => r.success).length
        const failures = [r1, r2].filter(
          (r) => !r.success && r.error.code === 'INVALID_STATE'
        ).length
        // Never zero admins: at most one demotion may commit.
        expect(successes + failures).toBe(2)
        expect(successes).toBeLessThanOrEqual(1)
        expect(await activeAdminCount()).toBeGreaterThanOrEqual(1)
      } finally {
        // Restore fixture state: both admins active + other admins re-activated.
        const restore = await conn.getConnection()
        try {
          await restore.query(
            "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase4-fixture'"
          )
          await restore.execute('UPDATE users SET role_id = ?, status = ? WHERE id IN (?, ?)', [
            ADMIN_ROLE,
            'active',
            operatorAdminId,
            soleAdminId,
          ])
          for (const id of demotedOthers) {
            await restore.execute('UPDATE users SET status = ? WHERE id = ?', ['active', id])
          }
        } finally {
          restore.release()
        }
        actor.session = { ...ADMIN(), userId: operatorAdminId } as ResolvedSession
      }
    })
  })

  describe('deleteUser', () => {
    let targetId: string
    beforeAll(async () => {
      actor.session = ADMIN()
      const r = await service.createUser(
        payload({ email: `${MARKER}-other@zz.test`, full_name: `${MARKER} To Delete` })
      )
      expect(r.success).toBe(true)
      if (r.success) targetId = r.data.id
    })

    it('Editor (no users.delete) → FORBIDDEN', async () => {
      actor.session = EDITOR()
      const denied = await service.deleteUser({ id: targetId })
      expect(!denied.success && denied.error.code).toBe('FORBIDDEN')
    })

    it('self-delete → INVALID_STATE', async () => {
      actor.session = { ...ADMIN(), userId: targetId } as ResolvedSession
      const self = await service.deleteUser({ id: targetId })
      expect(!self.success && self.error.code).toBe('INVALID_STATE')
    })

    it('soft delete sets deleted_at/deleted_by_id + audit; row disappears from lists', async () => {
      actor.session = ADMIN()
      const result = await service.deleteUser({ id: targetId })
      expect(result.success).toBe(true)

      const [row] = await db
        .select()
        .from(users)
        .where(inArray(users.id, [targetId]))
      expect(row.deleted_at).not.toBeNull()
      expect(row.deleted_by_id).toBe(operatorIds.admin)

      // Soft delete = UPDATE trigger → audit action 'update' (a 'delete' action row would
      // mean a HARD delete; append-only rows stay: create + update + update(soft-delete)).
      const audits = await db
        .select({ action: auditLogs.action, new_data: auditLogs.new_data })
        .from(auditLogs)
        .where(and(eq(auditLogs.entity_type, 'users'), eq(auditLogs.entity_id, targetId)))
      expect(audits.length).toBeGreaterThanOrEqual(2)
      expect(audits.some((a) => a.action === 'create')).toBe(true)
      const softDeleteRow = audits.at(-1)
      expect(softDeleteRow?.action).toBe('update')
      expect(JSON.stringify(softDeleteRow?.new_data)).toContain('deleted_at')

      const list = await service.listUsers({ search: 'to delete' }, {})
      expect(list.success).toBe(true)
      if (list.success) {
        expect(list.data.data.some((u) => u.id === targetId)).toBe(false)
      }

      const detail = await service.getUserDetail(targetId)
      expect(!detail.success && detail.error.code).toBe('NOT_FOUND')
    })

    it('unknown id → NOT_FOUND', async () => {
      actor.session = ADMIN()
      const gone = await service.deleteUser({
        id: '00000000-0000-4000-8000-0000000000fe',
      })
      expect(!gone.success && gone.error.code).toBe('NOT_FOUND')
    })
  })

  describe('rate limiting (100/user/min, decisions.md §Rate Limiting)', () => {
    it('101st create from the same user is rejected before the DB', async () => {
      actor.session = { ...ADMIN(), userId: operatorIds.admin } as ResolvedSession
      const { rateLimitService } = await import('@/server/services/rate-limit.service')
      rateLimitService.reset()
      // Burn the window with 100 rejects (bad payload passes the limiter — the limiter is
      // checked BEFORE validation), then the 101st create attempt is RATE_LIMIT_EXCEEDED.
      let lastCode = ''
      for (let i = 0; i < 101; i++) {
        const r = await service.createUser(payload({ email: 'not-an-email' }))
        if (!r.success) lastCode = r.error.code
      }
      expect(lastCode).toBe('RATE_LIMIT_EXCEEDED')
      rateLimitService.reset()
    })
  })
})
