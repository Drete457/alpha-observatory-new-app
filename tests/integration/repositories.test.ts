import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'
import { and, eq } from 'drizzle-orm'
import {
  activities,
  activityParticipants,
  activityTypes,
  auditLogs,
  users,
} from '@/server/db/schema'
import { setAuditContext } from '@/server/services/audit.service'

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

const SEED_ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const SEED_READ_ROLE = '10000000-0000-4000-8000-000000000003'
const MARKER = 'ZZP2TEST'

describe.skipIf(!databaseUrl)('repositories (live app_db, Phase 2)', () => {
  let db: import('drizzle-orm/mysql2').MySql2Database
  let roleRepository: typeof import('@/server/repositories/role.repository').roleRepository
  let userRepository: typeof import('@/server/repositories/user.repository').userRepository

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    const client = await import('@/server/db/client')
    db = client.db
    ;({ roleRepository } = await import('@/server/repositories/role.repository'))
    ;({ userRepository } = await import('@/server/repositories/user.repository'))
  })

  afterAll(async () => {
    const client = await import('@/server/db/client')
    await client.pool.end()
  })

  describe('roleRepository', () => {
    it('resolves seeded Admin permissions (16 keys)', async () => {
      const keys = await roleRepository.getPermissionsByRoleId(SEED_ADMIN_ROLE)
      expect(keys).toHaveLength(16)
      expect(keys).toContain('users.write')
      expect(keys).toContain('logs.read')
      expect(keys).toContain('dashboard.overview')
    })

    it('resolves seeded Read permissions (least-privilege §3.6)', async () => {
      const keys = await roleRepository.getPermissionsByRoleId(SEED_READ_ROLE)
      expect([...keys].sort()).toEqual(
        ['activities.read', 'profile.self', 'reception.read', 'users.read'].sort()
      )
    })

    it('getRoleById returns the system role metadata', async () => {
      const role = await roleRepository.getRoleById(SEED_ADMIN_ROLE)
      expect(role?.name).toBe('Admin')
      expect(role?.is_system).toBe(true)
    })

    it('listRolesWithPermissions covers the three seeded roles', async () => {
      const roles = await roleRepository.listRolesWithPermissions()
      expect(roles.map((r) => r.name)).toEqual(['Admin', 'Editor', 'Read'])
      const counts = Object.fromEntries(roles.map((r) => [r.name, r.permissions.length]))
      expect(counts).toEqual({ Admin: 16, Editor: 11, Read: 4 })
    })
  })

  describe('userRepository (audited, rolled back)', () => {
    it('create + softDelete + restore flow writes audit rows in the SAME transaction', async () => {
      const performerId = randomUUID()
      const subjectId = randomUUID()
      const email = `${MARKER.toLowerCase()}-${subjectId.slice(0, 8)}@example.test`

      await expect(
        db.transaction(async (tx) => {
          await setAuditContext(tx, {
            userId: performerId,
            ip: '203.0.113.9',
            userAgent: 'phase2-repo-test',
          })

          // performer must exist before FKs reference it
          await tx.insert(users).values({
            id: performerId,
            full_name: `${MARKER} Performer`,
            email: `${MARKER.toLowerCase()}-perf-${performerId.slice(0, 8)}@example.test`,
            role_id: SEED_ADMIN_ROLE,
            status: 'active',
          })

          const created = await userRepository.create(
            { full_name: `${MARKER} Subject`, email, role_id: SEED_READ_ROLE },
            { userId: performerId, ip: '203.0.113.9', userAgent: 'phase2-repo-test' },
            tx
          )
          // deterministic subject id: update would allow it; create generates its own.
          expect(created.full_name).toBe(`${MARKER} Subject`)
          expect(created.status).toBe('active')
          expect(created.created_by_id).toBeTruthy()

          const createdAudit = await tx
            .select()
            .from(auditLogs)
            .where(and(eq(auditLogs.action, 'create'), eq(auditLogs.entity_id, created.id)))
          expect(createdAudit).toHaveLength(1)
          expect(createdAudit[0].user_id).toBe(performerId)
          expect(createdAudit[0].ip_address).toBe('203.0.113.9')

          // soft delete → excluded from findById, visible via WithDeleted
          const deleted = await userRepository.softDelete(
            created.id,
            performerId,
            { userId: performerId, ip: null, userAgent: 'phase2-repo-test' },
            tx
          )
          expect(deleted).toBe(true)
          expect(await userRepository.findById(created.id, tx)).toBeNull()
          const withDeleted = await userRepository.findByIdWithDeleted(created.id, tx)
          expect(withDeleted?.deleted_at).toBeInstanceOf(Date)

          const deleteAudit = await tx
            .select()
            .from(auditLogs)
            .where(
              and(
                eq(auditLogs.action, 'update'),
                eq(auditLogs.entity_id, created.id),
                eq(auditLogs.user_id, performerId)
              )
            )
          expect(deleteAudit.length).toBeGreaterThanOrEqual(1)

          await userRepository.restore(
            created.id,
            { userId: performerId, ip: null, userAgent: 'phase2-repo-test' },
            tx
          )
          expect(await userRepository.findById(created.id, tx)).not.toBeNull()

          void subjectId
          throw new Error('rollback')
        })
      ).rejects.toThrow('rollback')

      // nothing survived the rollback
      const survivors = await db.select().from(users).where(eq(users.email, email))
      expect(survivors).toHaveLength(0)
      const orphanAudit = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.user_agent, 'phase2-repo-test'))
      expect(orphanAudit).toHaveLength(0)
    })

    it('cursor pagination + filters (limit+1 probe, search, status)', async () => {
      const performerId = randomUUID()
      // Every assertion inside the txn must fail the test through the rolled-back error.
      await expect(
        db.transaction(async (tx) => {
          await setAuditContext(tx, {
            userId: performerId,
            ip: null,
            userAgent: 'phase2-page-test',
          })
          await tx.insert(users).values({
            id: performerId,
            full_name: `${MARKER} Performer`,
            email: `${MARKER.toLowerCase()}-perf2-${performerId.slice(0, 8)}@example.test`,
            role_id: SEED_ADMIN_ROLE,
            status: 'active',
          })
          for (let i = 0; i < 3; i++) {
            await tx.insert(users).values({
              id: randomUUID(),
              full_name: `${MARKER} Row ${i}`,
              email: `${MARKER.toLowerCase()}-row${i}-${randomUUID().slice(0, 8)}@example.test`,
              role_id: SEED_READ_ROLE,
              status: i === 2 ? 'inactive' : 'active',
            })
          }

          const first = await userRepository.findAll({ search: MARKER }, { limit: 2 }, tx)
          expect(first.data).toHaveLength(2)
          expect(first.hasNextPage).toBe(true)
          expect(first.nextCursor).not.toBeNull()
          expect(first.hasPreviousPage).toBe(false)

          const second = await userRepository.findAll(
            { search: MARKER },
            { limit: 2, cursor: first.nextCursor! },
            tx
          )
          expect(second.data.length).toBeGreaterThanOrEqual(1)
          // no overlap between pages (cursor = last returned id, ordered by id)
          const firstIds = new Set(first.data.map((u) => u.id))
          for (const u of second.data) expect(firstIds.has(u.id)).toBe(false)
          expect(second.hasPreviousPage).toBe(true)

          const inactive = await userRepository.findAll(
            { search: MARKER, status: 'inactive' },
            {},
            tx
          )
          expect(inactive.data.every((u) => u.status === 'inactive')).toBe(true)

          await tx
            .update(users)
            .set({ deleted_at: new Date() })
            .where(eq(users.full_name, `${MARKER} Row 0`))
          const afterDelete = await userRepository.findAll({ search: MARKER }, {}, tx)
          expect(afterDelete.data.some((u) => u.full_name === `${MARKER} Row 0`)).toBe(false)
          const withDeleted = await userRepository.findAllWithDeleted({ search: MARKER }, {}, tx)
          expect(withDeleted.data.some((u) => u.full_name === `${MARKER} Row 0`)).toBe(true)

          throw new Error('rollback')
        })
      ).rejects.toThrow('rollback')

      // rollback really cleared everything
      const survivors = await db
        .select()
        .from(users)
        .where(eq(users.full_name, `${MARKER} Row 0`))
      expect(survivors).toHaveLength(0)
    })

    it('listParticipations window is INCLUSIVE on both boundary days (audit 2026-12-14)', async () => {
      const userId = randomUUID()
      const typeId = randomUUID()
      const markerEmail = `${MARKER.toLowerCase()}-win-${userId.slice(0, 8)}@example.test`
      const fromDay = '2026-06-01T00:00:00.000Z'
      const midDay = '2026-06-04T00:00:00.000Z'
      const toDay = '2026-06-07T00:00:00.000Z'
      const outsideDay = '2026-06-08T00:00:00.000Z'

      await expect(
        db.transaction(async (tx) => {
          await setAuditContext(tx, { userId, ip: null, userAgent: 'phase4-window-test' })
          await tx.insert(users).values({
            id: userId,
            full_name: `${MARKER} Window Subject`,
            email: markerEmail,
            role_id: SEED_READ_ROLE,
            status: 'active',
          })
          await tx.insert(activityTypes).values({
            id: typeId,
            name: `${MARKER} Type ${typeId.slice(0, 8)}`,
          })

          const activityIds: string[] = []
          for (const day of [fromDay, midDay, toDay, outsideDay]) {
            const activityId = randomUUID()
            activityIds.push(activityId)
            await tx.insert(activities).values({
              id: activityId,
              activity_type_id: typeId,
              activity_date: new Date(day),
              title: `${MARKER} Activity ${day.slice(0, 10)}`,
            })
            await tx.insert(activityParticipants).values({
              id: randomUUID(),
              activity_id: activityId,
              user_id: userId,
              attended_at: new Date(day),
            })
          }

          // Window as the export route builds it: from = midnight, to = endOfDayIso(day).
          const rows = await userRepository.listParticipations(
            { search: MARKER },
            { from: fromDay, to: '2026-06-07T23:59:59.999Z' },
            tx
          )
          const mine = rows.filter((r) => r.user_id === userId)
          const dates = mine.map((r) => r.activity_date.toISOString()).sort()
          expect(dates).toEqual([fromDay, midDay, toDay].sort())
          // The day AFTER the window stays excluded.
          expect(dates).not.toContain(outsideDay)

          // Exact-midnight upper bound (full ISO datetime caller) still includes that instant.
          const exact = await userRepository.listParticipations(
            { search: MARKER },
            { from: fromDay, to: toDay },
            tx
          )
          const exactDates = exact
            .filter((r) => r.user_id === userId)
            .map((r) => r.activity_date.toISOString())
          expect(exactDates).toContain(toDay)

          throw new Error('rollback')
        })
      ).rejects.toThrow('rollback')

      const survivors = await db.select().from(users).where(eq(users.email, markerEmail))
      expect(survivors).toHaveLength(0)
    })
  })

  describe('dashboard + presence repositories (rolled back)', () => {
    it('month counters use [start, nextStart) UTC boundaries; presence lists fresh active users only', async () => {
      const { dashboardRepository } = await import('@/server/repositories/dashboard.repository')
      const { presenceRepository } = await import('@/server/repositories/presence.repository')
      const { userPresence } = await import('@/server/db/schema')
      const { sql } = await import('drizzle-orm')

      const userId = randomUUID()
      const typeId = randomUUID()
      const markerEmail = `${MARKER.toLowerCase()}-dash-${userId.slice(0, 8)}@example.test`
      // Fixed month window: June 2026 (UTC).
      const monthStart = new Date('2026-06-01T00:00:00.000Z')
      const monthEnd = new Date('2026-07-01T00:00:00.000Z')

      await expect(
        db.transaction(async (tx) => {
          await setAuditContext(tx, { userId, ip: null, userAgent: 'dashboard-repo-test' })
          await tx.insert(users).values({
            id: userId,
            full_name: `${MARKER} Dash Subject`,
            email: markerEmail,
            role_id: SEED_READ_ROLE,
            status: 'active',
            created_at: new Date('2026-06-15T12:00:00.000Z'),
          })
          await tx.insert(activityTypes).values({
            id: typeId,
            name: `${MARKER} DashType ${typeId.slice(0, 8)}`,
          })

          // In-month activity (with participant) + boundary-excluded July activity.
          const inMonthId = randomUUID()
          await tx.insert(activities).values({
            id: inMonthId,
            activity_type_id: typeId,
            activity_date: new Date('2026-06-30T23:59:59.999Z'),
            title: `${MARKER} Dash June`,
          })
          await tx.insert(activityParticipants).values({
            id: randomUUID(),
            activity_id: inMonthId,
            user_id: userId,
          })
          await tx.insert(activities).values({
            id: randomUUID(),
            activity_type_id: typeId,
            activity_date: monthEnd, // exactly nextStart → excluded
            title: `${MARKER} Dash July`,
          })

          const counts = await dashboardRepository.activityCounts(monthStart, monthEnd, tx)
          expect(counts.this_month).toBeGreaterThanOrEqual(1)
          expect(counts.participants_this_month).toBeGreaterThanOrEqual(1)
          expect(counts.total).toBeGreaterThanOrEqual(counts.this_month)

          const userCounts = await dashboardRepository.userCounts(monthStart, tx)
          expect(userCounts.total).toBe(
            userCounts.active + userCounts.inactive + userCounts.suspended
          )
          expect(userCounts.new_this_month).toBeGreaterThanOrEqual(1)

          const pending = await dashboardRepository.pendingCounts(tx)
          expect(pending.total).toBeGreaterThanOrEqual(0)

          const ping = await dashboardRepository.ping()
          expect(ping.ok).toBe(true)
          expect(ping.latencyMs).not.toBeNull()

          // Presence: touch → visible in the online window with role joined.
          await presenceRepository.touch(userId, tx)
          const online = await presenceRepository.listOnline(5, tx)
          const me = online.find((u) => u.id === userId)
          expect(me).toBeDefined()
          expect(me?.role_name).toBe('Read')
          expect(me?.last_seen_at).toBeInstanceOf(Date)

          // Stale heartbeat (10 minutes old) falls out of the 5-minute window.
          await tx
            .update(userPresence)
            .set({ last_seen_at: sql`DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 10 MINUTE)` })
            .where(eq(userPresence.user_id, userId))
          const stale = await presenceRepository.listOnline(5, tx)
          expect(stale.find((u) => u.id === userId)).toBeUndefined()

          // Soft-deleted users never appear even with a fresh heartbeat.
          await presenceRepository.touch(userId, tx)
          await tx.update(users).set({ deleted_at: new Date() }).where(eq(users.id, userId))
          const afterDelete = await presenceRepository.listOnline(5, tx)
          expect(afterDelete.find((u) => u.id === userId)).toBeUndefined()

          throw new Error('rollback')
        })
      ).rejects.toThrow('rollback')

      const survivors = await db.select().from(users).where(eq(users.email, markerEmail))
      expect(survivors).toHaveLength(0)
    })
  })
})
