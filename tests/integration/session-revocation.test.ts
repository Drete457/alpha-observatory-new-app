/**
 * Server-side session revocation .
 * Exercises the REAL jwt callback against the live DB:
 *  - a token stamped with the current users.session_version refreshes fine;
 *  - bumping session_version (what revokeMySessions does) destroys older tokens
 *    on their next refresh (callback returns null);
 *  - a version-less token (fresh login) is stamped with the DB value;
 *  - userRepository.bumpSessionVersion writes an audited increment.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import dotenv from 'dotenv'
import { and, eq } from 'drizzle-orm'
import { auditLogs } from '@/server/db/schema'

function loadLocalEnv(): Record<string, string> {
  const root = process.cwd()
  for (const file of ['.env', '.env.local']) {
    const fullPath = path.join(root, file)
    if (existsSync(fullPath)) return dotenv.parse(readFileSync(fullPath))
  }
  return {}
}

const localEnv = loadLocalEnv()
const databaseUrl = process.env.DATABASE_URL ?? localEnv.DATABASE_URL
const MARKER = 'ZZSESSREV'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'

describe.skipIf(!databaseUrl)('session revocation via session_version (live app_db)', () => {
  let db: import('drizzle-orm/mysql2').MySql2Database
  let authConfig: typeof import('@/server/auth/config').authConfig
  let userRepository: typeof import('@/server/repositories/user.repository').userRepository
  let userId: string

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    process.env.AUTH_SECRET ??= localEnv.AUTH_SECRET ?? 'test-secret-for-jwt-callback'
    process.env.AUTH_GOOGLE_ID ??= 'test-google-client-id'
    process.env.AUTH_GOOGLE_SECRET ??= 'test-google-client-secret'
    const client = await import('@/server/db/client')
    db = client.db
    ;({ authConfig } = await import('@/server/auth/config'))
    ;({ userRepository } = await import('@/server/repositories/user.repository'))

    userId = randomUUID()
    const conn = (db as unknown as { $client: import('mysql2/promise').Pool }).$client
    const session = await conn.getConnection()
    try {
      await session.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'session-revocation-fixture'"
      )
      await session.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
      await session.execute(
        'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
        [userId, `${MARKER} User`, `${MARKER.toLowerCase()}@zz.test`, READ_ROLE, 'active']
      )
    } finally {
      session.release()
    }
  })

  afterAll(async () => {
    const client = await import('@/server/db/client')
    const conn = (db as unknown as { $client: import('mysql2/promise').Pool }).$client
    const session = await conn.getConnection()
    try {
      await session.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'session-revocation-cleanup'"
      )
      await session.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
    } finally {
      session.release()
      await client.pool.end()
    }
  })

  const jwt = (token: Record<string, unknown>) =>
    authConfig.callbacks!.jwt!({
      token,
      user: undefined,
      account: null,
      trigger: undefined,
      isNewUser: false,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)

  it('fresh (version-less) token is stamped with the DB session_version', async () => {
    const result = (await jwt({ id: userId, email: `${MARKER.toLowerCase()}@zz.test` })) as Record<
      string,
      unknown
    > | null
    expect(result).not.toBeNull()
    expect(result!.session_version).toBe(1) // column default
  })

  it('matching version refreshes; bumped version destroys the old token', async () => {
    const ok = (await jwt({
      id: userId,
      session_version: 1,
    })) as Record<string, unknown> | null
    expect(ok).not.toBeNull()
    expect(ok!.status).toBe('active')

    // "Sign out everywhere" — audited increment through the repository.
    const bumped = await userRepository.bumpSessionVersion(userId, {
      userId,
      ip: null,
      userAgent: 'session-revocation-test',
    })
    expect(bumped).toBe(true)

    const dead = await jwt({ id: userId, session_version: 1 })
    expect(dead).toBeNull() // old cookie is revoked server-side

    // A token stamped with the NEW version works again (fresh login on another device).
    const renewed = (await jwt({ id: userId, session_version: 2 })) as Record<
      string,
      unknown
    > | null
    expect(renewed).not.toBeNull()

    // The bump was audited by the users update trigger.
    const audits = await db
      .select({ action: auditLogs.action, new_data: auditLogs.new_data })
      .from(auditLogs)
      .where(and(eq(auditLogs.entity_type, 'users'), eq(auditLogs.entity_id, userId)))
    const updateRow = audits.find((a) => a.action === 'update')
    expect(updateRow).toBeDefined()
    expect(JSON.stringify(updateRow!.new_data)).toContain('session_version')
  })

  it('unknown/deleted user still destroys the session (existing invariant)', async () => {
    const gone = await jwt({ id: randomUUID(), session_version: 1 })
    expect(gone).toBeNull()
  })
})
