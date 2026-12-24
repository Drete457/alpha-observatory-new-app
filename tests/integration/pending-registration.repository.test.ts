import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'
import { and, eq } from 'drizzle-orm'
import { auditLogs, pendingRegistrations } from '@/server/db/schema'
import { AlreadyExistsError } from '@/lib/errors'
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
const MARKER = 'ZZP3TEST'

describe.skipIf(!databaseUrl)('pending-registration repository (live app_db, Phase 3)', () => {
  let db: import('drizzle-orm/mysql2').MySql2Database
  let repo: typeof import('@/server/repositories/pending-registration.repository').pendingRegistrationRepository

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    const client = await import('@/server/db/client')
    db = client.db
    ;({ pendingRegistrationRepository: repo } =
      await import('@/server/repositories/pending-registration.repository'))
  })

  afterAll(async () => {
    const client = await import('@/server/db/client')
    await client.pool.end()
  })

  it('create() inserts one pending row + exactly one trigger-written audit row', async () => {
    const id = randomUUID()
    const email = `${MARKER.toLowerCase()}-${id.slice(0, 8)}@example.test`
    const ctx = { userId: null, ip: '203.0.113.77', userAgent: 'phase3-repo-test' }

    await expect(
      db.transaction(async (tx) => {
        await setAuditContext(tx, ctx)

        const created = await repo.create(
          {
            full_name: `${MARKER} Registrant`,
            email,
            gender: 'female',
            group_age: '26-35',
            contact_type: 'volunteer',
            occupation: 'analyst',
            local_hour: 'evenings',
            media_contacted: ['email', 'facebook'],
            ip_address: ctx.ip,
            user_agent: ctx.userAgent,
          },
          ctx,
          tx
        )

        expect(created.status).toBe('pending')
        expect(created.full_name).toBe(`${MARKER} Registrant`)
        expect(created.email).toBe(email)
        expect(created.media_contacted).toEqual(['email', 'facebook'])
        expect(created.ip_address).toBe('203.0.113.77')
        expect(created.submitted_at).toBeInstanceOf(Date)

        // no manual audit INSERTs: the row must come from the AFTER INSERT trigger
        const audits = await tx
          .select()
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.entity_type, 'pending_registrations'),
              eq(auditLogs.entity_id, created.id)
            )
          )
        expect(audits).toHaveLength(1)
        expect(audits[0].action).toBe('create')
        expect(audits[0].user_id).toBeNull()
        expect(audits[0].ip_address).toBe('203.0.113.77')
        expect(audits[0].user_agent).toBe('phase3-repo-test')
        expect(audits[0].previous_data).toBeNull()
        const snapshot = audits[0].new_data as Record<string, unknown> | null
        expect(snapshot?.email).toBe(email)
        expect(snapshot?.status).toBe('pending')

        // round-trip reads
        const byId = await repo.findById(created.id, tx)
        expect(byId?.email).toBe(email)
        const byEmail = await repo.findPendingByEmail(email, tx)
        expect(byEmail?.id).toBe(created.id)

        throw new Error('rollback')
      })
    ).rejects.toThrow('rollback')

    const survivors = await db
      .select()
      .from(pendingRegistrations)
      .where(eq(pendingRegistrations.email, email))
    expect(survivors).toHaveLength(0)
    const orphanAudit = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.user_agent, 'phase3-repo-test'))
    expect(orphanAudit).toHaveLength(0)
  })

  it('duplicate pending email fails via the unique generated column (AlreadyExistsError)', async () => {
    const id = randomUUID()
    const email = `${MARKER.toLowerCase()}-dup-${id.slice(0, 8)}@example.test`
    const ctx = { userId: null, ip: null, userAgent: 'phase3-dup-test' }

    await expect(
      db.transaction(async (tx) => {
        await setAuditContext(tx, ctx)
        await repo.create({ full_name: `${MARKER} First`, email }, ctx, tx)

        // second pending with the same email — unique index must reject it
        await expect(
          repo.create({ full_name: `${MARKER} Second`, email }, ctx, tx)
        ).rejects.toBeInstanceOf(AlreadyExistsError)

        throw new Error('rollback')
      })
    ).rejects.toThrow(/rollback|duplicate|already exists/i)

    const survivors = await db
      .select()
      .from(pendingRegistrations)
      .where(eq(pendingRegistrations.email, email))
    expect(survivors).toHaveLength(0)
  })

  it('findPendingByEmail ignores reviewed rows (approved/rejected emails are reusable)', async () => {
    const id = randomUUID()
    const email = `${MARKER.toLowerCase()}-rev-${id.slice(0, 8)}@example.test`

    await expect(
      db.transaction(async (tx) => {
        await setAuditContext(tx, { userId: null, ip: null, userAgent: 'phase3-rev-test' })
        await tx.insert(pendingRegistrations).values({
          id,
          full_name: `${MARKER} Reviewed`,
          email,
          status: 'rejected',
        })
        expect(await repo.findPendingByEmail(email, tx)).toBeNull()
        // and a fresh pending insert succeeds despite the rejected duplicate
        const created = await repo.create(
          { full_name: `${MARKER} Again`, email },
          { userId: null, ip: null, userAgent: 'phase3-rev-test' },
          tx
        )
        expect(created.status).toBe('pending')
        throw new Error('rollback')
      })
    ).rejects.toThrow('rollback')
  })

  it('does not write the generated pending_email column (insert omits it)', async () => {
    const id = randomUUID()
    const email = `${MARKER.toLowerCase()}-gen-${id.slice(0, 8)}@example.test`

    await expect(
      db.transaction(async (tx) => {
        await setAuditContext(tx, { userId: null, ip: null, userAgent: 'phase3-gen-test' })
        const created = await repo.create(
          { full_name: `${MARKER} Generated`, email },
          { userId: null, ip: null, userAgent: 'phase3-gen-test' },
          tx
        )
        expect('pending_email' in created).toBe(false)
        const raw = await tx
          .select({ pending_email: pendingRegistrations.pending_email })
          .from(pendingRegistrations)
          .where(eq(pendingRegistrations.id, created.id))
        expect(raw[0]?.pending_email).toBe(email)
        throw new Error('rollback')
      })
    ).rejects.toThrow('rollback')
  })

  it('standalone create() (no caller tx) opens its own audited transaction', async () => {
    const id = randomUUID()
    const email = `${MARKER.toLowerCase()}-sa-${id.slice(0, 8)}@example.test`
    // repository-owned withAudit path — cleanup in the same run to keep the DB pristine
    const created = await repo.create(
      { full_name: `${MARKER} Standalone`, email },
      { userId: null, ip: '198.51.100.4', userAgent: 'phase3-standalone-test' }
    )
    try {
      expect(created.status).toBe('pending')
      const audits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entity_type, 'pending_registrations'),
            eq(auditLogs.entity_id, created.id)
          )
        )
      expect(audits).toHaveLength(1)
      expect(audits[0].user_agent).toBe('phase3-standalone-test')
    } finally {
      // Cleanup only (audit_logs is immutable by design; deleting the pending row
      // produces its own 'delete' audit row — correct append-only behavior).
      await db.delete(pendingRegistrations).where(eq(pendingRegistrations.id, created.id))
    }
  })
})
