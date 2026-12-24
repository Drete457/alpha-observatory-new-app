/**
 * Managed user photo (users edit form) — live DB flow mirroring profile-flow.test.ts:
 * RBAC (users.write), byte-level validation, audited users.image patches, orphan
 * cleanup on replace/remove, and the never-delete-foreign-URL guard.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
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
const MARKER = 'ZZUAVATAR'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'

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
      'x-forwarded-for': '203.0.113.77',
      'user-agent': 'user-avatar-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('managed user avatar flow (live app_db)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let users: typeof import('@/features/users/services/user.service')
  let avatarDir: string
  let operatorId = ''
  let targetId = ''

  const WRITER = () =>
    ({
      userId: operatorId,
      roleId: ADMIN_ROLE,
      status: 'active',
      permissions: ['users.read', 'users.write'],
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

  async function insertUser(fullName: string, email: string, roleId = READ_ROLE): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'uavatar-fixture'"
    )
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, fullName, email, roleId, 'active']
    )
    return id
  }

  /** Minimal valid PNG (sniff only reads the magic signature). */
  function pngFile(bytes = 64): File {
    const body = new Uint8Array(bytes)
    body.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    return new File([body], 'photo.png', { type: 'image/png' })
  }

  function avatarFiles(): string[] {
    return existsSync(avatarDir) ? readdirSync(avatarDir) : []
  }

  async function storedImage(id: string): Promise<string | null> {
    const rows = await q('SELECT image FROM users WHERE id = ?', [id])
    return (rows[0]?.image as string | null) ?? null
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    avatarDir = await mkdtemp(path.join(os.tmpdir(), 'zuavatar-'))
    process.env.AVATAR_UPLOAD_DIR = avatarDir

    await import('@/server/db/client')
    users = await import('@/features/users/services/user.service')
    const client = await import('@/server/db/client')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'uavatar-cleanup'"
    )
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER.toLowerCase()}%`])

    operatorId = await insertUser(
      `${MARKER} Operator`,
      `${MARKER.toLowerCase()}-op@alpha.test`,
      ADMIN_ROLE
    )
    targetId = await insertUser(`${MARKER} Target`, `${MARKER.toLowerCase()}-tgt@alpha.test`)
  })

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'uavatar-cleanup'"
      )
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER.toLowerCase()}%`])
      conn.release()
    }
    await rm(avatarDir, { recursive: true, force: true })
  })

  it('rejects unauthenticated callers', async () => {
    actor.session = null
    await expect(users.updateUserAvatar(targetId, pngFile())).resolves.toMatchObject({
      success: false,
      error: { code: 'UNAUTHORIZED' },
    })
    await expect(users.removeUserAvatar(targetId)).resolves.toMatchObject({
      success: false,
      error: { code: 'UNAUTHORIZED' },
    })
  })

  it('rejects callers without users.write (read-only role)', async () => {
    actor.session = READER()
    await expect(users.updateUserAvatar(targetId, pngFile())).resolves.toMatchObject({
      success: false,
      error: { code: 'FORBIDDEN' },
    })
    await expect(users.removeUserAvatar(targetId)).resolves.toMatchObject({
      success: false,
      error: { code: 'FORBIDDEN' },
    })
    expect(avatarFiles()).toHaveLength(0)
  })

  it('rejects a malformed target id before any DB or disk work', async () => {
    actor.session = WRITER()
    await expect(users.updateUserAvatar('not-a-guid', pngFile())).resolves.toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR' },
    })
    expect(avatarFiles()).toHaveLength(0)
  })

  it('rejects a missing/empty file and a non-image payload (magic sniff)', async () => {
    actor.session = WRITER()
    await expect(users.updateUserAvatar(targetId, null)).resolves.toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR', field: 'avatar' },
    })
    const svg = new File(['<svg onload="alert(1)"></svg>'], 'evil.svg', {
      type: 'image/svg+xml',
    })
    await expect(users.updateUserAvatar(targetId, svg)).resolves.toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR', field: 'avatar' },
    })
    expect(avatarFiles()).toHaveLength(0)
    expect(await storedImage(targetId)).toBeNull()
  })

  it('rejects an oversized payload on the ACTUAL bytes', async () => {
    actor.session = WRITER()
    const huge = pngFile(2 * 1024 * 1024 + 1)
    await expect(users.updateUserAvatar(targetId, huge)).resolves.toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR', field: 'avatar' },
    })
    expect(avatarFiles()).toHaveLength(0)
  })

  it('returns NOT_FOUND for an unknown target id', async () => {
    actor.session = WRITER()
    await expect(users.updateUserAvatar(randomUUID(), pngFile())).resolves.toMatchObject({
      success: false,
      error: { code: 'NOT_FOUND' },
    })
    expect(avatarFiles()).toHaveLength(0)
  })

  it('uploads a photo: stored file + users.image patch + audit row', async () => {
    actor.session = WRITER()
    const result = await users.updateUserAvatar(targetId, pngFile())
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.image).toMatch(/^\/uploads\/avatars\/[0-9a-f-]{36}\.png$/)
    expect(await storedImage(targetId)).toBe(result.data.image)
    expect(avatarFiles()).toHaveLength(1)

    const audit = await q(
      "SELECT action FROM audit_logs WHERE entity_type = 'users' AND entity_id = ? AND action = 'update'",
      [targetId]
    )
    expect(audit.length).toBeGreaterThanOrEqual(1)
  })

  it('replacing the photo deletes the previous stored file (no orphans)', async () => {
    actor.session = WRITER()
    const first = await storedImage(targetId)
    const result = await users.updateUserAvatar(targetId, pngFile(128))
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.image).not.toBe(first)
    expect(avatarFiles()).toHaveLength(1)
    const name = result.data.image!.split('/').pop()!
    expect(avatarFiles()).toEqual([name])
  })

  it('removing the photo clears users.image and deletes the stored file', async () => {
    actor.session = WRITER()
    const result = await users.removeUserAvatar(targetId)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.image).toBeNull()
    expect(await storedImage(targetId)).toBeNull()
    expect(avatarFiles()).toHaveLength(0)
  })

  it('remove on a photo-less user is a no-op success', async () => {
    actor.session = WRITER()
    await expect(users.removeUserAvatar(targetId)).resolves.toMatchObject({
      success: true,
      data: { image: null },
    })
  })

  it('never touches foreign (OAuth) URLs on replace or remove', async () => {
    actor.session = WRITER()
    const oauthUrl = 'https://lh3.googleusercontent.com/a/foreign-photo'
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'uavatar-fixture'"
    )
    await conn.execute('UPDATE users SET image = ? WHERE id = ?', [oauthUrl, targetId])

    const replaced = await users.updateUserAvatar(targetId, pngFile())
    expect(replaced.success).toBe(true)
    expect(avatarFiles()).toHaveLength(1) // only the NEW file; nothing foreign deleted

    // Put the foreign URL back, then remove: row cleared, disk untouched.
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'uavatar-fixture'"
    )
    await conn.execute('UPDATE users SET image = ? WHERE id = ?', [oauthUrl, targetId])
    const removed = await users.removeUserAvatar(targetId)
    expect(removed.success).toBe(true)
    expect(await storedImage(targetId)).toBeNull()
  })
})
