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
const MARKER = 'ZZP10PROF'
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
      'x-forwarded-for': '203.0.113.55',
      'user-agent': 'phase10-profile-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('profile flow (live app_db, Phase 10)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let profile: typeof import('@/features/profile/services/profile.service')
  let avatarDir: string

  const SELF = () =>
    ({
      userId: operatorId,
      roleId: READ_ROLE,
      status: 'active',
      permissions: ['profile.self', 'users.read'],
    }) as never
  const NO_KEY = () =>
    ({
      userId: operatorId,
      roleId: READ_ROLE,
      status: 'active',
      permissions: [],
    }) as never

  let operatorId = ''
  let countryId = ''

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

  async function insertUser(fullName: string, email: string, roleId = READ_ROLE): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase10-fixture'"
    )
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, fullName, email, roleId, 'active']
    )
    return id
  }

  /** Minimal valid PNG (signature + IHDR/IDAT/IEND-ish tail — sniff only reads magic). */
  function pngFile(bytes = 64): File {
    const body = new Uint8Array(bytes)
    body.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    return new File([body], 'avatar.png', { type: 'image/png' })
  }

  function svgFile(): File {
    return new File(['<svg onload="alert(1)"></svg>'], 'evil.svg', { type: 'image/svg+xml' })
  }

  function avatarFiles(): string[] {
    return existsSync(avatarDir) ? readdirSync(avatarDir) : []
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    avatarDir = await mkdtemp(path.join(os.tmpdir(), 'zzp10-avatars-'))
    process.env.AVATAR_UPLOAD_DIR = avatarDir

    await import('@/server/db/client')
    profile = await import('@/features/profile/services/profile.service')
    const client = await import('@/server/db/client')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase10-cleanup'"
    )
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER.toLowerCase()}%`])
    await conn.execute('DELETE FROM settings_countries WHERE name LIKE ?', [`%${MARKER}%`])

    operatorId = await insertUser(
      `${MARKER} Operator`,
      `${MARKER.toLowerCase()}@alpha.test`,
      ADMIN_ROLE
    )
    countryId = randomUUID()
    const taken = new Set(
      (await q('SELECT code FROM settings_countries')).map((r) => String(r.code))
    )
    let code = ''
    outer: for (let a = 0; a < 26; a++) {
      for (let b = 0; b < 26; b++) {
        const candidate = String.fromCharCode(65 + a) + String.fromCharCode(65 + b)
        if (!taken.has(candidate)) {
          code = candidate
          break outer
        }
      }
    }
    expect(code).not.toBe('')
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase10-fixture'"
    )
    await conn.execute(
      'INSERT INTO settings_countries (id, name, code, timezone, is_active) VALUES (?, ?, ?, ?, ?)',
      [countryId, `${MARKER} Land`, code, 'Europe/Lisbon', true]
    )
  })

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase10-cleanup'"
      )
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER.toLowerCase()}%`])
      await conn.execute('DELETE FROM settings_countries WHERE name LIKE ?', [`%${MARKER}%`])
      conn.release()
    }
    await rm(avatarDir, { recursive: true, force: true })
  })

  it('no session → UNAUTHORIZED on every path', async () => {
    actor.session = null
    await expect(profile.getMyProfile()).resolves.toMatchObject({
      success: false,
      error: { code: 'UNAUTHORIZED' },
    })
    await expect(profile.updateMyProfile({ full_name: 'Hacker' })).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    })
    await expect(profile.updateMyAvatar(pngFile())).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    })
    await expect(profile.removeMyAvatar()).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    })
    await expect(profile.getProfileFormOptions()).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    })
  })

  it('active session WITHOUT profile.self → FORBIDDEN everywhere', async () => {
    actor.session = NO_KEY()
    await expect(profile.getMyProfile()).resolves.toMatchObject({ error: { code: 'FORBIDDEN' } })
    await expect(profile.updateMyProfile({ full_name: 'X' })).resolves.toMatchObject({
      error: { code: 'FORBIDDEN' },
    })
    await expect(profile.updateMyAvatar(pngFile())).resolves.toMatchObject({
      error: { code: 'FORBIDDEN' },
    })
    await expect(profile.removeMyAvatar()).resolves.toMatchObject({
      error: { code: 'FORBIDDEN' },
    })
  })

  // -------------------------------------------------------------------------
  // Read path
  // -------------------------------------------------------------------------

  it('getMyProfile returns the SESSION row as a full DTO (role resolved, ISO dates)', async () => {
    actor.session = SELF()
    const result = await profile.getMyProfile()
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.id).toBe(operatorId)
    expect(result.data.full_name).toBe(`${MARKER} Operator`)
    expect(result.data.role.id).toBe(ADMIN_ROLE)
    expect(result.data.status).toBe('active')
    expect(typeof result.data.created_at).toBe('string')
    // DTOs never carry raw FK columns beyond the contract shape:
    expect(result.data).not.toHaveProperty('role_id')
  })

  it('options expose ONLY active countries + social networks (no roles/collaborators)', async () => {
    actor.session = SELF()
    const result = await profile.getProfileFormOptions()
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(Object.keys(result.data).sort()).toEqual(['countries', 'socialNetworks'])
    expect(result.data.countries.some((c) => c.id === countryId)).toBe(true)
    // Names only — never catalog ids/admin metadata on the self-service form.
    for (const name of result.data.socialNetworks) expect(typeof name).toBe('string')
  })

  it('update: whitelist fields persist with types; trigger writes the audit trail', async () => {
    actor.session = SELF()
    const result = await profile.updateMyProfile({
      full_name: `${MARKER} Renamed`,
      country_id: countryId,
      local_hour: 'evenings',
      media_contacted: 'instagram, tiktok',
      first_activity_date: '2026-01-15',
      gender: 'other',
      group_age: '26-35',
      occupation: 'Nurse',
      contact_type: 'volunteer',
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.country?.id).toBe(countryId)
    expect(result.data.media_contacted.map((m) => m.media_type)).toEqual(['instagram', 'tiktok'])
    expect(result.data.first_activity_date).toBe('2026-01-15T00:00:00.000Z')

    const rows = await q('SELECT full_name, country_id, gender FROM users WHERE id = ?', [
      operatorId,
    ])
    expect(rows[0]).toMatchObject({
      full_name: `${MARKER} Renamed`,
      country_id: countryId,
      gender: 'other',
    })
    const actions = await auditActions('users', operatorId)
    expect(actions.filter((a) => a === 'update').length).toBeGreaterThanOrEqual(1)
  })

  it('empty optionals clear to NULL; blank full_name stays required', async () => {
    actor.session = SELF()
    const cleared = await profile.updateMyProfile({
      full_name: `${MARKER} Renamed`,
      country_id: '',
      occupation: '',
      media_contacted: '',
    })
    expect(cleared.success).toBe(true)
    if (cleared.success) {
      expect(cleared.data.country).toBeNull()
      expect(cleared.data.occupation).toBeNull()
      expect(cleared.data.media_contacted).toEqual([])
    }

    const rows = await q('SELECT country_id, occupation FROM users WHERE id = ?', [operatorId])
    expect(rows[0]!.country_id).toBeNull()

    const blank = await profile.updateMyProfile({ full_name: '   ' })
    expect(!blank.success && blank.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'full_name',
    })
  })

  it('tampered role_id / status / email are REJECTED (strict schema, DoD bullet 2) with zero writes', async () => {
    actor.session = SELF()
    for (const key of ['role_id', 'status', 'email', 'followed_by_id'] as const) {
      const parsed = await profile.updateMyProfile({
        full_name: 'Tamper',
        [key]: key === 'status' ? 'suspended' : key === 'email' ? 'x@x.test' : READ_ROLE,
      })
      expect(!parsed.success && parsed.error).toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    const rows = await q(
      'SELECT full_name, role_id, status, followed_by_id FROM users WHERE id = ?',
      [operatorId]
    )
    expect(rows[0]).toMatchObject({
      full_name: `${MARKER} Renamed`,
      role_id: ADMIN_ROLE,
      status: 'active',
      followed_by_id: null,
    })
  })

  it('unknown country_id → VALIDATION_ERROR field country_id (FK pre-check, no write)', async () => {
    actor.session = SELF()
    const result = await profile.updateMyProfile({
      full_name: `${MARKER} Renamed`,
      country_id: randomUUID(),
    })
    expect(!result.success && result.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'country_id',
    })
    const rows = await q('SELECT country_id FROM users WHERE id = ?', [operatorId])
    expect(rows[0]!.country_id).toBeNull()
  })

  it('avatar upload: stores file under /uploads/avatars/<uuid>.png + audits the users UPDATE', async () => {
    actor.session = SELF()
    const result = await profile.updateMyAvatar(pngFile())
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.image).toMatch(/^\/uploads\/avatars\/[0-9a-f-]{36}\.png$/)

    const files = avatarFiles()
    expect(files).toHaveLength(1)
    const stored = path.basename(result.data.image!)
    expect(files).toContain(stored)

    const rows = await q('SELECT image FROM users WHERE id = ?', [operatorId])
    expect(rows[0]!.image).toBe(result.data.image)
    const actions = await auditActions('users', operatorId)
    expect(actions.filter((a) => a === 'update').length).toBeGreaterThanOrEqual(2)
  })

  it('replace: previous stored file is deleted, the row and DTO follow the new URL', async () => {
    actor.session = SELF()
    const before = avatarFiles()
    expect(before).toHaveLength(1)
    const result = await profile.updateMyAvatar(pngFile(96))
    expect(result.success).toBe(true)
    if (!result.success) return
    const after = avatarFiles()
    expect(after).toHaveLength(1) // old gone, new present
    expect(after[0]).not.toBe(before[0])
    expect(after[0]).toBe(path.basename(result.data.image!))
  })

  it('oversized file (client hint AND real bytes) → VALIDATION_ERROR, zero files, zero writes', async () => {
    actor.session = SELF()
    const snapshotBefore = avatarFiles().join()
    const rowsBefore = await q('SELECT image FROM users WHERE id = ?', [operatorId])

    // >2MB File — rejected on the size hint before any read.
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 10)], 'big.png', { type: 'image/png' })
    const result = await profile.updateMyAvatar(big)
    expect(!result.success && result.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'avatar',
    })
    expect(avatarFiles().join()).toBe(snapshotBefore)
    const rowsAfter = await q('SELECT image FROM users WHERE id = ?', [operatorId])
    expect(rowsAfter[0]!.image).toBe(rowsBefore[0]!.image)
  })

  it('non-image content (SVG/script payload) → VALIDATION_ERROR regardless of declared MIME', async () => {
    actor.session = SELF()
    const snapshotBefore = avatarFiles().join()
    const result = await profile.updateMyAvatar(svgFile())
    expect(!result.success && result.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      field: 'avatar',
    })
    // A .png filename with an HTML body inside must fail too (magic bytes decide):
    const polyglot = new File(['<html>FFD8FF</html>'], 'fake.png', { type: 'image/png' })
    const spoof = await profile.updateMyAvatar(polyglot)
    expect(!spoof.success && spoof.error.code).toBe('VALIDATION_ERROR')

    expect(avatarFiles().join()).toBe(snapshotBefore)
  })

  it('missing/empty payload → VALIDATION_ERROR; non-File junk never touches disk', async () => {
    actor.session = SELF()
    await expect(profile.updateMyAvatar(null)).resolves.toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR', field: 'avatar' },
    })
    await expect(profile.updateMyAvatar(new File([], 'empty.png'))).resolves.toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    })
    await expect(profile.updateMyAvatar('not-a-file')).resolves.toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    })
  })

  it('remove: row → NULL, our file deleted; a Google-style URL is cleared but NEVER deleted', async () => {
    actor.session = SELF()
    const removed = await profile.removeMyAvatar()
    expect(removed.success).toBe(true)
    if (removed.success) expect(removed.data.image).toBeNull()
    expect(avatarFiles()).toHaveLength(0)

    // Foreign URL (OAuth provisioning shape) → remove clears the row, no fs delete attempt.
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase10-fixture'"
    )
    await conn.execute('UPDATE users SET image = ? WHERE id = ?', [
      'https://lh3.googleusercontent.com/a/ACg8k=zzp10',
      operatorId,
    ])
    const googleRemove = await profile.removeMyAvatar()
    expect(googleRemove.success).toBe(true)
    const rows = await q('SELECT image FROM users WHERE id = ?', [operatorId])
    expect(rows[0]!.image).toBeNull()
    // idempotent second remove (image already NULL) still succeeds:
    const again = await profile.removeMyAvatar()
    expect(again.success).toBe(true)
  })

  it('rate limit: 21st avatar attempt inside the window → RATE_LIMIT_EXCEEDED (100/min on update)', async () => {
    actor.session = SELF()
    // Distinct bucket user keeps this deterministic without starving other tests: a
    // throwaway session holding profile.self but a fresh userId.
    const floodId = await insertUser(`${MARKER} Flood`, `${MARKER.toLowerCase()}flood@alpha.test`)
    actor.session = {
      userId: floodId,
      roleId: READ_ROLE,
      status: 'active',
      permissions: ['profile.self'],
    } as never
    let last: Awaited<ReturnType<typeof profile.updateMyAvatar>> | null = null
    for (let i = 0; i < 21; i++) {
      last = await profile.updateMyAvatar(pngFile())
    }
    expect(last && !last.success && last.error.code).toBe('RATE_LIMIT_EXCEEDED')
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase10-cleanup'"
    )
    await conn.execute('DELETE FROM users WHERE id = ?', [floodId])
  })
})
