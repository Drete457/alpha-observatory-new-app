/**
 * Public "contacted by" picker (live app_db):
 *  - repository search: ACTIVE + non-deleted only, NAMES-ONLY projection, LIKE
 *    wildcard escaping, opaque-cursor pagination;
 *  - public route handler: anonymous access, Zod caps, per-visitor rate limit;
 *  - submit pipeline: contacted_by_id must reference an ACTIVE user (suspended /
 *    inactive / soft-deleted / unknown ids are rejected with a generic field error).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import dotenv from 'dotenv'
import { eq } from 'drizzle-orm'
import { pendingRegistrations, users } from '@/server/db/schema'

// The route's connection() guard needs Next's request scope; calling GET directly
// in vitest has none — stub ONLY connection (everything else stays real).
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return { ...actual, connection: async () => {} }
})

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
const SEED_READ_ROLE = '10000000-0000-4000-8000-000000000003'
const TAG = `ZzCollab${Date.now() % 100000}`

function headersFor(ip: string): Headers {
  // One trusted proxy appends the real peer (rightmost); requires hops=1.
  return new Headers({
    'x-forwarded-for': `10.0.0.1, ${ip}`,
    'user-agent': 'collab-picker-test',
  })
}

describe.skipIf(!databaseUrl)('public collaborator picker (live app_db)', () => {
  let db: import('drizzle-orm/mysql2').MySql2Database
  let userRepository: typeof import('@/server/repositories/user.repository').userRepository
  let submitRegistration: typeof import('@/features/registration/services/registration.service').submitRegistration
  let GET: typeof import('@/app/api/registration/collaborators/route').GET

  // create() mints its own UUID — capture the returned ids.
  const ids = {
    activeA: '',
    activeB: '',
    suspended: '',
    inactive: '',
    ghost: '',
    wildcard: '',
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    process.env.TRUSTED_PROXY_HOPS = '1'
    const client = await import('@/server/db/client')
    db = client.db
    ;({ userRepository } = await import('@/server/repositories/user.repository'))
    ;({ submitRegistration } =
      await import('@/features/registration/services/registration.service'))
    ;({ GET } = await import('@/app/api/registration/collaborators/route'))

    const ctx = { userId: null, ip: null, userAgent: 'collab-picker-fixture' }
    const mk = async (
      key: keyof typeof ids,
      full_name: string,
      suffix: string,
      status: 'active' | 'inactive' | 'suspended' = 'active'
    ) => {
      const created = await userRepository.create(
        {
          full_name,
          email: `${TAG.toLowerCase()}-${suffix}@example.test`,
          role_id: SEED_READ_ROLE,
          status,
        },
        ctx
      )
      ids[key] = created.id
    }
    await mk('activeA', `${TAG} Ana`, 'a')
    await mk('activeB', `${TAG} Bruno`, 'b')
    await mk('suspended', `${TAG} Suspended`, 's', 'suspended')
    await mk('inactive', `${TAG} Inactive`, 'i', 'inactive')
    await mk('ghost', `${TAG} Ghost`, 'g')
    // deleted_by_id is a FK to users.id — use another fixture user as the actor.
    await userRepository.softDelete(ids.ghost, ids.activeA, ctx)
    await mk('wildcard', `${TAG} 100%_x`, 'w')
  })

  afterAll(async () => {
    delete process.env.TRUSTED_PROXY_HOPS
    for (const id of Object.values(ids)) {
      await db.delete(users).where(eq(users.id, id))
    }
    const client = await import('@/server/db/client')
    const { rateLimitService } = await import('@/server/services/rate-limit.service')
    rateLimitService.reset()
    await client.pool.end()
  })

  describe('userRepository.searchActiveCollaborators', () => {
    it('returns ONLY { id, full_name } of active, non-deleted users', async () => {
      const page = await userRepository.searchActiveCollaborators(TAG, { limit: 50 })
      const foundIds = page.data.map((r) => r.id)
      expect(foundIds).toContain(ids.activeA)
      expect(foundIds).toContain(ids.activeB)
      expect(foundIds).not.toContain(ids.suspended)
      expect(foundIds).not.toContain(ids.inactive)
      expect(foundIds).not.toContain(ids.ghost)
      for (const row of page.data) {
        expect(Object.keys(row).sort()).toEqual(['full_name', 'id'])
      }
    })

    it('escapes LIKE wildcards: "%" matches literally, not everything', async () => {
      const page = await userRepository.searchActiveCollaborators(`${TAG} 100%`, { limit: 50 })
      expect(page.data.map((r) => r.id)).toEqual([ids.wildcard])
    })

    it('cursor pagination: limit=1 pages through the fixture without repeats', async () => {
      const first = await userRepository.searchActiveCollaborators(TAG, { limit: 1 })
      expect(first.data).toHaveLength(1)
      expect(first.hasNextPage).toBe(true)
      expect(first.nextCursor).toBeTruthy()

      const seen = new Set(first.data.map((r) => r.id))
      let cursor = first.nextCursor
      while (cursor) {
        const next = await userRepository.searchActiveCollaborators(TAG, {
          limit: 1,
          cursor,
        })
        for (const row of next.data) {
          expect(seen.has(row.id)).toBe(false)
          seen.add(row.id)
        }
        cursor = next.nextCursor
      }
      // activeA, activeB, wildcard (suspended/inactive/ghost excluded)
      expect(seen.size).toBe(3)
      expect(seen.has(ids.wildcard)).toBe(true)
    })

    it('isActiveCollaborator: active true; suspended/inactive/soft-deleted/unknown false', async () => {
      expect(await userRepository.isActiveCollaborator(ids.activeA)).toBe(true)
      expect(await userRepository.isActiveCollaborator(ids.suspended)).toBe(false)
      expect(await userRepository.isActiveCollaborator(ids.inactive)).toBe(false)
      expect(await userRepository.isActiveCollaborator(ids.ghost)).toBe(false)
      expect(await userRepository.isActiveCollaborator(randomUUID())).toBe(false)
    })
  })

  describe('GET /api/registration/collaborators (anonymous route handler)', () => {
    const call = (query: string, ip: string) =>
      GET({
        nextUrl: new URL(`http://localhost/api/registration/collaborators?${query}`),
        headers: headersFor(ip),
      } as never)

    it('200 names-only envelope, no-store, no session required', async () => {
      const res = await call(`q=${TAG}&limit=50`, '203.0.113.200')
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-store')
      const body = (await res.json()) as {
        success: boolean
        data: { data: Array<Record<string, unknown>> }
      }
      expect(body.success).toBe(true)
      expect(body.data.data.length).toBeGreaterThanOrEqual(3)
      for (const row of body.data.data) {
        expect(Object.keys(row).sort()).toEqual(['full_name', 'id'])
      }
    })

    it('400 VALIDATION_ERROR on oversized q / limit above the cap', async () => {
      const big = await call(`q=${'a'.repeat(101)}`, '203.0.113.201')
      expect(big.status).toBe(400)
      const bigLimit = await call('limit=51', '203.0.113.201')
      expect(bigLimit.status).toBe(400)
    })

    it('429 after 30 requests in the window from the same visitor', async () => {
      const ip = '203.0.113.202'
      for (let i = 0; i < 30; i++) {
        const res = await call(`q=${TAG}`, ip)
        expect(res.status).toBe(200)
      }
      const blocked = await call(`q=${TAG}`, ip)
      expect(blocked.status).toBe(429)
      // A different visitor is unaffected (per-visitor buckets).
      const other = await call(`q=${TAG}`, '203.0.113.203')
      expect(other.status).toBe(200)
    })
  })

  describe('submitRegistration contacted_by_id server guard', () => {
    const emails: string[] = []
    const attempt = async (contactedById: string | undefined, label: string) => {
      const email = `${TAG.toLowerCase()}-${label}-${Date.now()}@example.test`
      emails.push(email)
      return submitRegistration(
        {
          full_name: 'Collab Registrant',
          email,
          contacted_by_id: contactedById,
          turnstileToken: 'tok',
        },
        headersFor(`203.0.113.${210 + (emails.length % 10)}`)
      )
    }

    afterAll(async () => {
      for (const email of emails) {
        await db.delete(pendingRegistrations).where(eq(pendingRegistrations.email, email))
      }
    })

    it('active collaborator id → stored on the pending row', async () => {
      const result = await attempt(ids.activeA, 'ok')
      expect(result.success).toBe(true)
      if (!result.success) return
      const rows = await db
        .select()
        .from(pendingRegistrations)
        .where(eq(pendingRegistrations.id, result.data.id))
      expect(rows[0].contacted_by_id).toBe(ids.activeA)
    })

    it('suspended / soft-deleted / unknown ids → generic VALIDATION_ERROR field=contacted_by_id, zero rows', async () => {
      for (const [label, id] of [
        ['susp', ids.suspended],
        ['ghost', ids.ghost],
        ['unknown', randomUUID()],
      ] as const) {
        const result = await attempt(id, label)
        expect(result.success).toBe(false)
        if (!result.success) {
          expect(result.error.code).toBe('VALIDATION_ERROR')
          expect(result.error.field).toBe('contacted_by_id')
        }
      }
      const rows = await db
        .select()
        .from(pendingRegistrations)
        .where(eq(pendingRegistrations.full_name, 'Collab Registrant'))
      expect(
        rows.filter((r) => r.contacted_by_id !== null && r.contacted_by_id !== ids.activeA)
      ).toHaveLength(0)
    })
  })
})
