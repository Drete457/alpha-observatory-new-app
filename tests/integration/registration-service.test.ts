import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'
import { and, eq } from 'drizzle-orm'
import { auditLogs, pendingRegistrations, users } from '@/server/db/schema'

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
const MARKER = 'ZZP3SVC'
const UA = 'phase3-service-test'

function headersFor(ip: string): Headers {
  // One trusted proxy appends the real peer (rightmost); the left entry is forged.
  // Requires TRUSTED_PROXY_HOPS=1 — pinned in beforeAll (trusted-proxy contract).
  return new Headers({ 'x-forwarded-for': `10.0.0.1, ${ip}`, 'user-agent': UA })
}

describe.skipIf(!databaseUrl)('registration service pipeline (live app_db, Phase 3)', () => {
  let db: import('drizzle-orm/mysql2').MySql2Database
  let submitRegistration: typeof import('@/features/registration/services/registration.service').submitRegistration

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    process.env.TRUSTED_PROXY_HOPS = '1' // simulate the trusted-proxy deployment
    const client = await import('@/server/db/client')
    db = client.db
    ;({ submitRegistration } =
      await import('@/features/registration/services/registration.service'))
  })

  afterAll(async () => {
    delete process.env.TRUSTED_PROXY_HOPS
    const client = await import('@/server/db/client')
    const { rateLimitService } = await import('@/server/services/rate-limit.service')
    rateLimitService.reset()
    await client.pool.end()
  })

  async function cleanup(emails: string[]) {
    for (const email of emails) {
      await db.delete(pendingRegistrations).where(eq(pendingRegistrations.email, email))
    }
  }

  it('happy path: pending row + trigger audit + NO users row', async () => {
    const email = `${MARKER.toLowerCase()}-ok-${Date.now()}@example.test`
    const cleanResult = await submitRegistration(
      {
        full_name: ' Phase3 Service User ',
        email,
        gender: 'f',
        group_age: '26a35',
        contact_type: 'vol',
        turnstileToken: 'tok',
      },
      headersFor('203.0.113.10')
    )
    expect(cleanResult.success).toBe(true)
    if (!cleanResult.success) return

    try {
      const rows = await db
        .select()
        .from(pendingRegistrations)
        .where(eq(pendingRegistrations.id, cleanResult.data.id))
      expect(rows).toHaveLength(1)
      expect(rows[0].status).toBe('pending')
      expect(rows[0].full_name).toBe('Phase3 Service User')
      expect(rows[0].gender).toBe('female')
      expect(rows[0].group_age).toBe('26-35')
      expect(rows[0].contact_type).toBe('volunteer')
      expect(rows[0].ip_address).toBe('203.0.113.10')

      const audits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entity_type, 'pending_registrations'),
            eq(auditLogs.entity_id, rows[0].id)
          )
        )
      expect(audits).toHaveLength(1)
      expect(audits[0].action).toBe('create')

      const createdUsers = await db.select().from(users).where(eq(users.email, email))
      expect(createdUsers).toHaveLength(0)
      // Public submissions can NEVER propose a role (privilege-escalation guard).
      expect(rows[0].role_id).toBeNull()
    } finally {
      await cleanup([email])
    }
  })

  it('duplicate pending email → SAME generic success (no enumeration oracle), no second row', async () => {
    const email = `${MARKER.toLowerCase()}-dup-${Date.now()}@example.test`
    const first = await submitRegistration(
      { full_name: 'Dup One', email, turnstileToken: 'tok' },
      headersFor('203.0.113.11')
    )
    expect(first.success).toBe(true)
    if (!first.success) return
    try {
      const second = await submitRegistration(
        { full_name: 'Dup Two', email, turnstileToken: 'tok' },
        headersFor('203.0.113.11')
      )
      // Indistinguishable from a fresh submission (no enumeration oracle).
      expect(second.success).toBe(true)
      if (second.success) expect(second.data.id).toBe(first.data.id)
      const rows = await db
        .select()
        .from(pendingRegistrations)
        .where(eq(pendingRegistrations.email, email))
      expect(rows).toHaveLength(1)
      expect(rows[0].full_name).toBe('Dup One') // second submission did NOT overwrite
    } finally {
      await cleanup([email])
    }
  })

  it('direct clients (no trusted IP): distinct reg_bucket cookies get distinct quotas; no global choke point', async () => {
    delete process.env.TRUSTED_PROXY_HOPS // direct connection → ip null (forgeable headers ignored)
    const cookieA = '11111111-1111-4111-8111-111111111111'
    const cookieB = '22222222-2222-4222-8222-222222222222'
    const h = (bucket: string | null) =>
      new Headers({
        'x-forwarded-for': '6.6.6.6', // forged — MUST be ignored with hops=0
        ...(bucket ? { cookie: `reg_bucket=${bucket}` } : {}),
        'user-agent': UA,
      })
    const attempt = (bucket: string | null) =>
      submitRegistration(
        { full_name: 'RL2', email: 'not-an-email', turnstileToken: 'tok' },
        h(bucket)
      )

    // Burn cookie A's bucket (30 per 10-min window in the no-IP tier).
    for (let i = 0; i < 30; i++) {
      const r = await attempt(cookieA)
      expect(!r.success && r.error.code).toBe('VALIDATION_ERROR')
    }
    const blocked = await attempt(cookieA)
    expect(!blocked.success && blocked.error.code).toBe('RATE_LIMIT_EXCEEDED')

    // Cookie B is unaffected — no shared global bucket.
    const other = await attempt(cookieB)
    expect(!other.success && other.error.code).toBe('VALIDATION_ERROR')

    // Cookie-less clients: the looser fallback must not block at the 6th attempt
    // (the OLD global 5/h `unknown` bucket locked everyone out here).
    for (let i = 0; i < 6; i++) {
      const r = await attempt(null)
      expect(!r.success && r.error.code).toBe('VALIDATION_ERROR')
    }
    process.env.TRUSTED_PROXY_HOPS = '1'
  })

  it('honeypot filled → BOT_DETECTED with zero DB writes', async () => {
    const email = `${MARKER.toLowerCase()}-bot-${Date.now()}@example.test`
    const result = await submitRegistration(
      { full_name: 'Bot', email, turnstileToken: 'tok', website: 'http://spam.test' },
      headersFor('203.0.113.12')
    )
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.code).toBe('BOT_DETECTED')
    const rows = await db
      .select()
      .from(pendingRegistrations)
      .where(eq(pendingRegistrations.email, email))
    expect(rows).toHaveLength(0)
  })

  it('a forged role_id in the public payload is silently dropped (never stored)', async () => {
    const email = `${MARKER.toLowerCase()}-role-${Date.now()}@example.test`
    const result = await submitRegistration(
      {
        full_name: 'Role Forger',
        email,
        turnstileToken: 'tok',
        // Admin role id — the schema no longer accepts this key at all.
        role_id: '10000000-0000-4000-8000-000000000001',
      } as never,
      headersFor('203.0.113.14')
    )
    expect(result.success).toBe(true)
    try {
      const rows = await db
        .select()
        .from(pendingRegistrations)
        .where(eq(pendingRegistrations.email, email))
      expect(rows).toHaveLength(1)
      expect(rows[0].role_id).toBeNull()
    } finally {
      await cleanup([email])
    }
  })

  it('tampered payloads → VALIDATION_ERROR without touching the DB', async () => {
    const base = { full_name: 'Tamper', email: 'tamper@example.test' }
    const noToken = await submitRegistration({ ...base } as never, headersFor('203.0.113.13'))
    expect(noToken.success).toBe(false)
    if (!noToken.success) {
      expect(noToken.error.code).toBe('VALIDATION_ERROR')
      expect(noToken.error.field).toBe('turnstileToken')
    }
    const blankToken = await submitRegistration(
      { ...base, turnstileToken: '' },
      headersFor('203.0.113.13')
    )
    expect(blankToken.success).toBe(false)
    const badEmail = await submitRegistration(
      { full_name: 'Tamper', email: 'not-an-email', turnstileToken: 'tok' },
      headersFor('203.0.113.13')
    )
    expect(badEmail.success).toBe(false)
    if (!badEmail.success) expect(badEmail.error.field).toBe('email')

    const rows = await db
      .select()
      .from(pendingRegistrations)
      .where(eq(pendingRegistrations.full_name, 'Tamper'))
    expect(rows).toHaveLength(0)
  })

  it('rate limit: 6th submission from the same IP → RATE_LIMIT_EXCEEDED', async () => {
    // unique IP per run so parallel suites never share the bucket; invalid email keeps
    // the journey DB-free — the limiter counts the ATTEMPT before validation (step 1).
    const ip = `203.0.113.${100 + (process.pid % 50)}`
    const codes: string[] = []
    for (let i = 0; i < 6; i++) {
      const result = await submitRegistration(
        { full_name: 'RL', email: 'not-an-email', turnstileToken: 'tok' },
        headersFor(ip)
      )
      if (!result.success) codes.push(result.error.code)
    }
    expect(codes.slice(0, 5)).toEqual(Array(5).fill('VALIDATION_ERROR'))
    expect(codes[5]).toBe('RATE_LIMIT_EXCEEDED')

    const rows = await db
      .select()
      .from(pendingRegistrations)
      .where(eq(pendingRegistrations.full_name, 'RL'))
    expect(rows).toHaveLength(0)
  })
})
