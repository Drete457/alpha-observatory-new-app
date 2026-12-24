/**
 * External access tokens — live app_db integration:
 * generate (hash-only storage + audit create), auth (valid/expired/garbage),
 * read-only external query + export audit, revoke (audit delete), lazy purge.
 */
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
const MARKER = 'ZZTOK'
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
      'x-forwarded-for': '203.0.113.99',
      'user-agent': 'access-token-flow-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

const externalHeaders = () =>
  new Headers({ 'x-forwarded-for': '198.51.100.7', 'user-agent': 'owner-ai-client' })

describe.skipIf(!databaseUrl)('access token flow (live app_db)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let service: typeof import('@/features/administration/services/access-token.service')
  let external: typeof import('@/server/services/external-api.service')
  let cryptoHelpers: typeof import('@/server/services/access-token.service')
  let operatorId = ''

  const ADMIN = () =>
    ({
      userId: operatorId,
      roleId: READ_ROLE,
      status: 'active',
      permissions: ['settings.manage'],
    }) as never
  const READER = () =>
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

  async function auditActions(entityId: string): Promise<string[]> {
    const rows = await q(
      "SELECT action FROM audit_logs WHERE entity_type = 'api_access_tokens' AND entity_id = ? ORDER BY occurred_at",
      [entityId]
    )
    return rows.map((r) => String(r.action))
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    const client = await import('@/server/db/client')
    service = await import('@/features/administration/services/access-token.service')
    external = await import('@/server/services/external-api.service')
    cryptoHelpers = await import('@/server/services/access-token.service')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'token-test-cleanup'"
    )
    await conn.execute('DELETE FROM api_access_tokens WHERE name LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])

    operatorId = randomUUID()
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [
        operatorId,
        `${MARKER} Admin`,
        `${MARKER.toLowerCase()}-admin@alpha.test`,
        READ_ROLE,
        'active',
      ]
    )
  })

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'token-test-cleanup'"
      )
      await conn.execute('DELETE FROM api_access_tokens WHERE name LIKE ?', [`%${MARKER}%`])
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
      conn.release()
    }
    const { rateLimitService } = await import('@/server/services/rate-limit.service')
    rateLimitService.reset()
    const client = await import('@/server/db/client')
    await client.pool.end()
  })

  it('no session → UNAUTHORIZED; without settings.manage → FORBIDDEN everywhere', async () => {
    actor.session = null
    expect((await service.listAccessTokens()).success).toBe(false)
    expect((await service.generateAccessToken({ name: 'x', ttl_days: 1 })).success).toBe(false)

    actor.session = READER()
    const list = await service.listAccessTokens()
    expect(list.success).toBe(false)
    if (list.success) return
    expect(list.error.code).toBe('FORBIDDEN')
    const gen = await service.generateAccessToken({ name: `${MARKER} nope`, ttl_days: 1 })
    expect(gen.success).toBe(false)
    if (gen.success) return
    expect(gen.error.code).toBe('FORBIDDEN')
  })

  it('generate: stores ONLY the hash (never plaintext), audit create, DTO has no hash', async () => {
    actor.session = ADMIN()
    const result = await service.generateAccessToken({
      name: `${MARKER} owner-ai`,
      description: 'integration',
      ttl_days: 7,
    })
    expect(result.success).toBe(true)
    if (!result.success) return

    const { token, dto } = result.data
    expect(token).toMatch(/^aoat_/)
    expect(dto.token_prefix).toBe(token.slice(0, 12))
    expect('token_hash' in dto).toBe(false)
    expect(dto.expired).toBe(false)
    expect(dto.created_by?.full_name).toBe(`${MARKER} Admin`)

    const rows = await q('SELECT token_hash, token_prefix FROM api_access_tokens WHERE id = ?', [
      dto.id,
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.token_hash).toBe(cryptoHelpers.hashToken(token))
    expect(String(rows[0]!.token_hash)).not.toBe(token)
    // plaintext appears NOWHERE in the row
    const [full] = await q('SELECT * FROM api_access_tokens WHERE id = ?', [dto.id])
    expect(JSON.stringify(full)).not.toContain(token)

    expect(await auditActions(dto.id)).toEqual(['create'])

    // expiry ≈ now + 7 days (±1 min)
    const delta = new Date(dto.expires_at).getTime() - Date.now()
    expect(delta).toBeGreaterThan(7 * 86400_000 - 60_000)
    expect(delta).toBeLessThanOrEqual(7 * 86400_000 + 60_000)

    // ttl > 7 rejected before any write
    const bad = await service.generateAccessToken({ name: `${MARKER} bad`, ttl_days: 8 })
    expect(bad.success).toBe(false)
    if (bad.success) return
    expect(bad.error.code).toBe('VALIDATION_ERROR')
  })

  it('external auth: valid Bearer works; garbage/expired/revoked tokens never authenticate', async () => {
    actor.session = ADMIN()
    const created = await service.generateAccessToken({ name: `${MARKER} auth`, ttl_days: 1 })
    expect(created.success).toBe(true)
    if (!created.success) return
    const { token, dto } = created.data

    const ok = await external.authenticateExternalToken(`Bearer ${token}`, externalHeaders())
    expect(ok?.id).toBe(dto.id)

    expect(await external.authenticateExternalToken(null, externalHeaders())).toBeNull()
    expect(await external.authenticateExternalToken('Basic abc', externalHeaders())).toBeNull()
    expect(await external.authenticateExternalToken('Bearer junk', externalHeaders())).toBeNull()
    expect(
      await external.authenticateExternalToken(
        `Bearer ${cryptoHelpers.generatePlaintextToken()}`,
        externalHeaders()
      )
    ).toBeNull()

    // expire it directly (fixture marker; NOT admin state)
    await conn.execute(
      'UPDATE api_access_tokens SET expires_at = CURRENT_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id = ?',
      [dto.id]
    )
    expect(
      await external.authenticateExternalToken(`Bearer ${token}`, externalHeaders())
    ).toBeNull()
  })

  it('external query: whitelisted dataset returns rows + writes export audit attributed to token creator', async () => {
    actor.session = ADMIN()
    const created = await service.generateAccessToken({ name: `${MARKER} query`, ttl_days: 1 })
    expect(created.success).toBe(true)
    if (!created.success) return
    const { token, dto } = created.data

    const authed = await external.authenticateExternalToken(`Bearer ${token}`, externalHeaders())
    expect(authed).not.toBeNull()

    const outcome = await external.queryExternalDataset(
      authed!,
      'countries',
      { limit: 10 },
      externalHeaders()
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.result.dataset).toBe('countries')
    expect(outcome.result.rows.length).toBeGreaterThan(0)

    const bad = await external.queryExternalDataset(authed!, 'audit_logs', {}, externalHeaders())
    expect(bad.ok).toBe(false)

    // export audit is async fire-and-forget — poll briefly
    await new Promise((r) => setTimeout(r, 300))
    const exports = await q(
      "SELECT user_id, new_data FROM audit_logs WHERE entity_type = 'api_access_tokens' AND entity_id = ? AND action = 'export'",
      [dto.id]
    )
    expect(exports.length).toBeGreaterThanOrEqual(1)
    expect(exports[0]!.user_id).toBe(operatorId)
    expect(JSON.stringify(exports[0]!.new_data)).toContain('external-api')
  })

  it('revoke: hard delete + audit delete; token immediately unauthenticated', async () => {
    actor.session = ADMIN()
    const created = await service.generateAccessToken({ name: `${MARKER} revoke`, ttl_days: 1 })
    expect(created.success).toBe(true)
    if (!created.success) return
    const { token, dto } = created.data

    const del = await service.deleteAccessToken({ id: dto.id })
    expect(del.success).toBe(true)
    expect(await q('SELECT id FROM api_access_tokens WHERE id = ?', [dto.id])).toHaveLength(0)
    expect(await auditActions(dto.id)).toEqual(['create', 'delete'])
    expect(
      await external.authenticateExternalToken(`Bearer ${token}`, externalHeaders())
    ).toBeNull()

    const missing = await service.deleteAccessToken({ id: dto.id })
    expect(missing.success).toBe(false)
    if (missing.success) return
    expect(missing.error.code).toBe('NOT_FOUND')
  })

  it('lazy purge: rows expired > grace days are hard-deleted on list; recent-expired kept', async () => {
    actor.session = ADMIN()
    const old = await service.generateAccessToken({ name: `${MARKER} old`, ttl_days: 1 })
    const recent = await service.generateAccessToken({ name: `${MARKER} recent`, ttl_days: 1 })
    expect(old.success && recent.success).toBe(true)
    if (!old.success || !recent.success) return

    await conn.execute(
      'UPDATE api_access_tokens SET expires_at = CURRENT_TIMESTAMP(3) - INTERVAL 4 DAY WHERE id = ?',
      [old.data.dto.id]
    )
    await conn.execute(
      'UPDATE api_access_tokens SET expires_at = CURRENT_TIMESTAMP(3) - INTERVAL 1 DAY WHERE id = ?',
      [recent.data.dto.id]
    )

    const list = await service.listAccessTokens()
    expect(list.success).toBe(true)
    if (!list.success) return

    expect(
      await q('SELECT id FROM api_access_tokens WHERE id = ?', [old.data.dto.id])
    ).toHaveLength(0)
    const kept = list.data.find((t) => t.id === recent.data.dto.id)
    expect(kept).toBeDefined()
    expect(kept!.expired).toBe(true)
    // purge is audited as a delete
    expect(await auditActions(old.data.dto.id)).toEqual(['create', 'delete'])
  })
})
