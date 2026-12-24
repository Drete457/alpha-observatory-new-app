/**
 * Social networks feature (live app_db):
 *  - catalog is APPEND-ONLY: create + activation toggle audited; duplicate names
 *    rejected; there is NO delete/rename service path;
 *  - public registration stores normalized entries (blank handles dropped) and
 *    rejects forged/deactivated platforms;
 *  - approval copies pending.social into user_social;
 *  - users create/update: active-catalog guard for NEW platforms, stored
 *    platforms survive deactivation, [] clears, DTO surfaces the entries.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import dotenv from 'dotenv'
import { eq, like } from 'drizzle-orm'
import { auditLogs, pendingRegistrations, userSocial, users } from '@/server/db/schema'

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
const TAG = `ZzSoc${Date.now() % 100000}`
const READ_ROLE = '10000000-0000-4000-8000-000000000003'
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'

// Mutable "logged-in" actor for the RBAC-gated services (user-service.test pattern).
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
    new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1', 'user-agent': 'social-test' }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

function headersFor(ip: string): Headers {
  return new Headers({ 'x-forwarded-for': `10.0.0.1, ${ip}`, 'user-agent': 'social-test' })
}

describe.skipIf(!databaseUrl)('social networks (live app_db)', () => {
  let db: import('drizzle-orm/mysql2').MySql2Database
  let settingsRepository: typeof import('@/server/repositories/settings.repository').settingsRepository
  let userRepository: typeof import('@/server/repositories/user.repository').userRepository
  let submitRegistration: typeof import('@/features/registration/services/registration.service').submitRegistration
  let admin: typeof import('@/features/administration/services/administration.service')
  let userService: typeof import('@/features/users/services/user.service')
  let approval: typeof import('@/features/approvals/services/approval.service')

  const catalogIds: string[] = []
  const userIds: string[] = []
  const emails: string[] = []
  let adminId = ''
  let networkA = '' // stays active
  let networkB = '' // gets deactivated mid-suite

  const ADMIN = () =>
    ({
      userId: adminId,
      roleId: ADMIN_ROLE,
      status: 'active',
      // Full seeded Admin key set — the role-grant guard compares permission sets.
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
    }) as import('@/server/rbac/resolve-permissions').ResolvedSession

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    process.env.TRUSTED_PROXY_HOPS = '1'
    const client = await import('@/server/db/client')
    db = client.db
    ;({ settingsRepository } = await import('@/server/repositories/settings.repository'))
    ;({ userRepository } = await import('@/server/repositories/user.repository'))
    ;({ submitRegistration } =
      await import('@/features/registration/services/registration.service'))
    admin = await import('@/features/administration/services/administration.service')
    userService = await import('@/features/users/services/user.service')
    approval = await import('@/features/approvals/services/approval.service')

    const ctx = { userId: null, ip: null, userAgent: 'social-fixture' }
    const adminUser = await userRepository.create(
      {
        full_name: `${TAG} Admin`,
        email: `${TAG.toLowerCase()}-admin@example.test`,
        role_id: ADMIN_ROLE,
        status: 'active',
      },
      ctx
    )
    adminId = adminUser.id
    userIds.push(adminId)
    emails.push(adminUser.email)

    const a = await settingsRepository.createSocialNetwork({ name: `${TAG} NetA` }, ctx)
    const b = await settingsRepository.createSocialNetwork({ name: `${TAG} NetB` }, ctx)
    networkA = a.name
    networkB = b.name
    catalogIds.push(a.id, b.id)
  })

  afterAll(async () => {
    delete process.env.TRUSTED_PROXY_HOPS
    const { rateLimitService } = await import('@/server/services/rate-limit.service')
    rateLimitService.reset()
    const client = await import('@/server/db/client')
    // Dedicated connection with the audit context NULLed: pooled connections still
    // carry @audit_user_id from the last withAudit transaction, so the users DELETE
    // trigger would re-insert audit rows referencing the user being deleted (or an
    // already-deleted fixture actor) → ER_NO_REFERENCED_ROW_2 on fk_audit_user.
    const conn = (db as unknown as { $client: import('mysql2/promise').Pool }).$client
    const session = await conn.getConnection()
    try {
      await session.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'social-cleanup'"
      )
      for (const email of emails) {
        await session.execute('DELETE FROM pending_registrations WHERE email = ?', [email])
      }
      for (const id of userIds) {
        // user_social cascades on user delete; audit rows are append-only (kept).
        await session.execute('DELETE FROM users WHERE id = ?', [id])
      }
      for (const id of catalogIds) {
        await session.execute('DELETE FROM settings_social_networks WHERE id = ?', [id])
      }
    } finally {
      session.release()
      await client.pool.end()
    }
  })

  describe('catalog administration (settings.manage, append-only)', () => {
    it('create is audited; duplicate name → ALREADY_EXISTS field=name', async () => {
      actor.session = ADMIN()
      const audits = await db.select().from(auditLogs).where(eq(auditLogs.entity_id, catalogIds[0]))
      expect(audits.map((a) => a.action)).toContain('create')
      expect(audits[0].entity_type).toBe('settings_social_networks')

      const dup = await admin.createSocialNetwork({ name: networkA })
      expect(dup.success).toBe(false)
      if (!dup.success) {
        expect(dup.error.code).toBe('ALREADY_EXISTS')
        expect(dup.error.field).toBe('name')
      }
    })

    it('unauthenticated / non-admin callers are rejected', async () => {
      actor.session = null
      expect((await admin.listSocialNetworks()).success).toBe(false)
      actor.session = { ...ADMIN(), permissions: ['users.read'] } as ReturnType<typeof ADMIN>
      const forbidden = await admin.createSocialNetwork({ name: `${TAG} Nope` })
      expect(forbidden.success).toBe(false)
      if (!forbidden.success) expect(forbidden.error.code).toBe('FORBIDDEN')
    })

    it('activation toggle is audited and hides the network from the ACTIVE list', async () => {
      actor.session = ADMIN()
      const off = await admin.setSocialNetworkActive({ id: catalogIds[1], is_active: false })
      expect(off.success).toBe(true)
      const active = await settingsRepository.listActiveSocialNetworks()
      expect(active.map((n) => n.name)).toContain(networkA)
      expect(active.map((n) => n.name)).not.toContain(networkB)

      const audits = await db.select().from(auditLogs).where(eq(auditLogs.entity_id, catalogIds[1]))
      expect(audits.map((a) => a.action)).toContain('update')
    })

    it('usage counts reflect stored user_social rows', async () => {
      actor.session = ADMIN()
      const created = await userService.createUser({
        full_name: `${TAG} Holder`,
        email: `${TAG.toLowerCase()}-holder@example.test`,
        role_id: READ_ROLE,
        social: [{ platform: networkA, handle: '@holder' }],
      })
      expect(created.success).toBe(true)
      if (!created.success) return
      userIds.push(created.data.id)
      emails.push(created.data.email)

      const list = await admin.listSocialNetworks()
      expect(list.success).toBe(true)
      if (!list.success) return
      const row = list.data.find((n) => n.name === networkA)
      expect(row?.users_count).toBe(1)
    })
  })

  describe('public registration pipeline', () => {
    const submit = async (label: string, social?: Array<{ platform: string; handle: string }>) => {
      const email = `${TAG.toLowerCase()}-${label}-${Date.now()}@example.test`
      emails.push(email)
      const result = await submitRegistration(
        { full_name: `${TAG} Registrant`, email, social, turnstileToken: 'tok' },
        headersFor(`203.0.113.${220 + (emails.length % 20)}`)
      )
      return { result, email }
    }

    it('stores normalized entries: blank handles dropped, duplicates collapsed', async () => {
      const { result } = await submit('norm', [
        { platform: networkA, handle: '  @reg  ' },
        { platform: networkA, handle: '@final' },
        { platform: `${TAG} NetB`, handle: '   ' }, // deactivated AND blank → dropped silently
      ])
      expect(result.success).toBe(true)
      if (!result.success) return
      const rows = await db
        .select()
        .from(pendingRegistrations)
        .where(eq(pendingRegistrations.id, result.data.id))
      expect(rows[0].social).toEqual([{ platform: networkA, handle: '@final' }])
    })

    it('forged / deactivated platform with a handle → VALIDATION_ERROR field=social, zero rows', async () => {
      for (const [label, platform] of [
        ['forged', 'NotARealNetwork'],
        ['deact', networkB],
      ] as const) {
        const { result, email } = await submit(label, [{ platform, handle: 'x' }])
        expect(result.success).toBe(false)
        if (!result.success) {
          expect(result.error.code).toBe('VALIDATION_ERROR')
          expect(result.error.field).toBe('social')
        }
        const rows = await db
          .select()
          .from(pendingRegistrations)
          .where(eq(pendingRegistrations.email, email))
        expect(rows).toHaveLength(0)
      }
    })

    it('approval copies pending.social into user_social (and the DTO surfaces it)', async () => {
      actor.session = ADMIN()
      const { result } = await submit('approve', [{ platform: networkA, handle: '@approved' }])
      expect(result.success).toBe(true)
      if (!result.success) return

      const approved = await approval.approveRegistration({ id: result.data.id })
      expect(approved.success).toBe(true)
      if (!approved.success) return
      userIds.push(approved.data.id)
      emails.push(approved.data.email)
      expect(approved.data.social).toEqual([
        { id: expect.any(String), platform: networkA, handle: '@approved' },
      ])
      const stored = await db
        .select()
        .from(userSocial)
        .where(eq(userSocial.user_id, approved.data.id))
      expect(stored.map((r) => ({ platform: r.platform, handle: r.handle }))).toEqual([
        { platform: networkA, handle: '@approved' },
      ])
    })
  })

  describe('users create/edit guards', () => {
    it('create with a deactivated/unknown platform → VALIDATION_ERROR field=social', async () => {
      actor.session = ADMIN()
      const bad = await userService.createUser({
        full_name: `${TAG} Bad`,
        email: `${TAG.toLowerCase()}-bad@example.test`,
        role_id: READ_ROLE,
        social: [{ platform: networkB, handle: 'x' }],
      })
      expect(bad.success).toBe(false)
      if (!bad.success) {
        expect(bad.error.code).toBe('VALIDATION_ERROR')
        expect(bad.error.field).toBe('social')
      }
      const rows = await db
        .select()
        .from(users)
        .where(like(users.email, `${TAG.toLowerCase()}-bad%`))
      expect(rows).toHaveLength(0)
    })

    it('stored platform survives deactivation on edit; NEW deactivated platform rejected; [] clears', async () => {
      actor.session = ADMIN()
      // Holder has networkA stored. Deactivate networkA — the stored entry must
      // remain editable (same platform re-submitted is allowed).
      await admin.setSocialNetworkActive({ id: catalogIds[0], is_active: false })
      const holder = await db
        .select()
        .from(users)
        .where(like(users.email, `${TAG.toLowerCase()}-holder%`))
      const holderId = holder[0].id

      const keep = await userService.updateUser({
        id: holderId,
        social: [{ platform: networkA, handle: '@updated' }],
      })
      expect(keep.success).toBe(true)
      if (keep.success) {
        expect(keep.data.social.map((s) => s.handle)).toEqual(['@updated'])
      }

      // Adding a DIFFERENT deactivated platform is rejected.
      const addDeactivated = await userService.updateUser({
        id: holderId,
        social: [
          { platform: networkA, handle: '@updated' },
          { platform: networkB, handle: 'new' },
        ],
      })
      expect(addDeactivated.success).toBe(false)

      // [] clears everything.
      const cleared = await userService.updateUser({ id: holderId, social: [] })
      expect(cleared.success).toBe(true)
      if (cleared.success) expect(cleared.data.social).toEqual([])
      const stored = await db.select().from(userSocial).where(eq(userSocial.user_id, holderId))
      expect(stored).toHaveLength(0)

      // Reactivate for the remaining tests / live catalog hygiene.
      await admin.setSocialNetworkActive({ id: catalogIds[0], is_active: true })
    })

    it('form options expose ACTIVE names only; blank-handle selections are dropped on create', async () => {
      actor.session = ADMIN()
      const options = await userService.getUserFormOptions()
      expect(options.success).toBe(true)
      if (options.success) {
        expect(options.data.socialNetworks).toContain(networkA)
        expect(options.data.socialNetworks).not.toContain(networkB)
      }

      const created = await userService.createUser({
        full_name: `${TAG} Blank`,
        email: `${TAG.toLowerCase()}-blank@example.test`,
        role_id: READ_ROLE,
        social: [{ platform: networkA, handle: '   ' }],
      })
      expect(created.success).toBe(true)
      if (!created.success) return
      userIds.push(created.data.id)
      emails.push(created.data.email)
      expect(created.data.social).toEqual([])
    })
  })
})
