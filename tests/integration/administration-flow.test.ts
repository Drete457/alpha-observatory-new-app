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
const MARKER = 'ZZP8SVC'
const READ_ROLE = '10000000-0000-4000-8000-000000000003'
const MANAGE_PERMISSION = '20000000-0000-4000-8000-000000000012' // settings.manage
const USERS_READ = '20000000-0000-4000-8000-000000000001'
const LOGS_READ = '20000000-0000-4000-8000-000000000013'

// Append-only audit trail: deterministic setting ids would carry previous runs'
// create/update/delete lines, so keys are unique per run (history always starts empty).
const RUN = String(Date.now())
const FLAG_KEY = `phase8-flag-${RUN}`
const JSON_KEY = `phase8-json-${RUN}`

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
      'x-forwarded-for': '203.0.113.22',
      'user-agent': 'phase8-administration-test',
    }),
}))

vi.mock('@/server/rbac/resolve-permissions', () => ({
  resolvePermissions: async () => actor.session,
}))

describe.skipIf(!databaseUrl)('administration flow (live app_db, Phase 8)', () => {
  let conn: import('mysql2/promise').PoolConnection
  let service: typeof import('@/features/administration/services/administration.service')
  let operatorId = ''
  let testRoleId = ''
  let lockoutRoleId = ''

  const ADMIN = () =>
    ({
      userId: operatorId,
      roleId: READ_ROLE,
      status: 'active',
      permissions: ['settings.manage', 'logs.read'],
    }) as never
  // Any active session WITHOUT settings.manage — the roles matrix must still read.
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
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase8-fixture'"
    )
    await conn.execute(
      'INSERT INTO users (id, full_name, email, role_id, status) VALUES (?, ?, ?, ?, ?)',
      [id, fullName, email, roleId, 'active']
    )
    return id
  }

  async function insertRole(name: string, permissionIds: string[]): Promise<string> {
    const id = randomUUID()
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase8-fixture'"
    )
    await conn.execute('INSERT INTO roles (id, name, description, is_system) VALUES (?, ?, ?, ?)', [
      id,
      name,
      `${MARKER} temporary role`,
      false,
    ])
    for (const permission_id of permissionIds) {
      await conn.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
        id,
        permission_id,
      ])
    }
    return id
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    const client = await import('@/server/db/client')
    service = await import('@/features/administration/services/administration.service')
    const pool = (client.db as unknown as { $client: import('mysql2/promise').Pool }).$client
    conn = await pool.getConnection()

    // cleanup leftovers of interrupted runs (audit rows stay — append-only)
    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase8-cleanup'"
    )
    const staleRoles = await q('SELECT id FROM roles WHERE description LIKE ?', [`%${MARKER}%`])
    for (const r of staleRoles) {
      await conn.execute('DELETE FROM role_permissions WHERE role_id = ?', [String(r.id)])
      await conn.execute('DELETE FROM roles WHERE id = ?', [String(r.id)])
    }
    await conn.execute(
      'DELETE FROM users WHERE country_id IN (SELECT id FROM settings_countries WHERE name LIKE ?)',
      [`%${MARKER}%`]
    )
    await conn.execute('DELETE FROM settings_countries WHERE name LIKE ?', [`%${MARKER}%`])
    await conn.execute('DELETE FROM settings_generic WHERE id LIKE ?', [`%phase8%`])
    await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])

    operatorId = await insertUser(`${MARKER} Admin`, `${MARKER.toLowerCase()}-admin@alpha.test`)
    testRoleId = await insertRole(`${MARKER} Role`, [USERS_READ, LOGS_READ])
  })

  afterAll(async () => {
    if (conn) {
      await conn.query(
        "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase8-cleanup'"
      )
      for (const roleId of [testRoleId, lockoutRoleId]) {
        if (!roleId) continue
        await conn.execute('DELETE FROM role_permissions WHERE role_id = ?', [roleId])
        await conn.execute('DELETE FROM roles WHERE id = ?', [roleId])
      }
      await conn.execute(
        'DELETE FROM users WHERE country_id IN (SELECT id FROM settings_countries WHERE name LIKE ?)',
        [`%${MARKER}%`]
      )
      await conn.execute('DELETE FROM settings_countries WHERE name LIKE ?', [`%${MARKER}%`])
      await conn.execute('DELETE FROM settings_generic WHERE id LIKE ?', ['%phase8%'])
      await conn.execute('DELETE FROM users WHERE email LIKE ?', [`%${MARKER}%`])
      conn.release()
    }
  })

  it('upsert creates + audited, value typed by column, updated_by resolved in DTO', async () => {
    actor.session = ADMIN()
    const result = await service.upsertGenericSetting({
      id: FLAG_KEY.toUpperCase(), // schema normalizes → lowercase
      type: 'boolean',
      value: 'true',
      description: 'Phase 8 flag',
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.id).toBe(FLAG_KEY)
    expect(result.data.value).toBe(true)
    expect(result.data.updated_by?.full_name).toBe(`${MARKER} Admin`)

    const rows = await q('SELECT value, updated_by_id FROM settings_generic WHERE id = ?', [
      FLAG_KEY,
    ])
    expect(JSON.parse(String(rows[0]!.value))).toBe(true)
    expect(rows[0]!.updated_by_id).toBe(operatorId)

    expect(await auditActions('settings_generic', FLAG_KEY)).toEqual(['create'])
  })

  it('upsert on the same key UPDATEs (one row, second audit line, new value/type)', async () => {
    actor.session = ADMIN()
    const result = await service.upsertGenericSetting({
      id: FLAG_KEY,
      type: 'number',
      value: '42',
      description: '   ',
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.type).toBe('number')
    expect(result.data.value).toBe(42)
    expect(result.data.description).toBeNull() // '' → NULL (clear semantics)

    const rows = await q('SELECT COUNT(*) AS n FROM settings_generic WHERE id = ?', [FLAG_KEY])
    expect(Number(rows[0]!.n)).toBe(1)
    expect(await auditActions('settings_generic', FLAG_KEY)).toEqual(['create', 'update'])
  })

  it('type↔value mismatch → VALIDATION_ERROR on field value; json round-trips natively', async () => {
    actor.session = ADMIN()
    const bad = await service.upsertGenericSetting({ id: 'phase8-x', type: 'number', value: 'abc' })
    expect(bad.success).toBe(false)
    if (bad.success) return
    expect(bad.error.code).toBe('VALIDATION_ERROR')
    expect(bad.error.field).toBe('value')

    const ok = await service.upsertGenericSetting({
      id: JSON_KEY,
      type: 'json',
      value: '{"a":[1,2]}',
    })
    expect(ok.success).toBe(true)
    if (!ok.success) return
    expect(ok.data.value).toEqual({ a: [1, 2] })
  })

  it('list returns all keys (sorted); delete removes + audits; second delete → NOT_FOUND', async () => {
    actor.session = ADMIN()
    const list = await service.listGenericSettings()
    expect(list.success).toBe(true)
    if (!list.success) return
    const ids = list.data.map((s) => s.id)
    expect(ids).toContain(FLAG_KEY)
    expect(ids).toContain(JSON_KEY)

    const del = await service.deleteGenericSetting({ id: JSON_KEY })
    expect(del.success).toBe(true)
    expect(await auditActions('settings_generic', JSON_KEY)).toEqual(['create', 'delete'])

    const again = await service.deleteGenericSetting({ id: JSON_KEY })
    expect(again.success).toBe(false)
    if (again.success) return
    expect(again.error.code).toBe('NOT_FOUND')
  })

  it('least privilege: active session WITHOUT settings.manage → FORBIDDEN everywhere', async () => {
    actor.session = READER()
    for (const call of [
      service.listGenericSettings(),
      service.upsertGenericSetting({ id: 'phase8-nope', type: 'string', value: 'x' }),
      service.deleteGenericSetting({ id: 'phase8-nope' }),
      service.listCountries(),
      service.createCountry({ name: 'Nope', code: 'ZZ', timezone: 'UTC' }),
      service.setRolePermissions({ role_id: testRoleId, permission_ids: [] }),
    ]) {
      const result = await call
      expect(result.success).toBe(false)
      if (!result.success) expect(result.error.code).toBe('FORBIDDEN')
    }
    const leftover = await q('SELECT id FROM settings_generic WHERE id = ?', ['phase8-nope'])
    expect(leftover).toHaveLength(0)
  })

  it('no session → UNAUTHORIZED', async () => {
    actor.session = null
    const result = await service.listGenericSettings()
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.code).toBe('UNAUTHORIZED')
  })

  it('country create: code uppercased, duplicate code → ALREADY_EXISTS (field code)', async () => {
    actor.session = ADMIN()
    const created = await service.createCountry({
      name: `  ${MARKER} Land  `,
      code: 'p8',
      timezone: 'Europe/Lisbon',
    })
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(created.data.code).toBe('P8')
    expect(created.data.name).toBe(`${MARKER} Land`)
    expect(created.data.users_count).toBe(0)
    expect(created.data.is_active).toBe(true)

    const dup = await service.createCountry({
      name: `${MARKER} Other`,
      code: 'P8',
      timezone: 'UTC',
    })
    expect(dup.success).toBe(false)
    if (dup.success) return
    expect(dup.error.code).toBe('ALREADY_EXISTS')
    expect(dup.error.field).toBe('code')
  })

  it('invalid timezone rejected client-verified schema-side (Intl IANA probe)', async () => {
    actor.session = ADMIN()
    const result = await service.createCountry({
      name: `${MARKER} Mars`,
      code: 'M9',
      timezone: 'Mars/Olympus',
    })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.code).toBe('VALIDATION_ERROR')
    expect(result.error.field).toBe('timezone')
  })

  it('update: toggle + rename audited-at-DB-absent (no settings_countries triggers — D5), NOT_FOUND for unknown id', async () => {
    actor.session = ADMIN()
    const list = await service.listCountries()
    expect(list.success).toBe(true)
    if (!list.success) return
    const target = list.data.find((c) => c.code === 'P8')!
    expect(target).toBeTruthy()

    const updated = await service.updateCountry({
      id: target.id,
      name: `${MARKER} Renamed`,
      code: 'p8', // lower again — normalizes to P8, same row (exclude self)
      timezone: 'UTC',
      is_active: false,
    })
    expect(updated.success).toBe(true)
    if (!updated.success) return
    expect(updated.data.name).toBe(`${MARKER} Renamed`)
    expect(updated.data.is_active).toBe(false)

    const countryAudit = await q('SELECT id FROM audit_logs WHERE entity_type = ? LIMIT 1', [
      'settings_countries',
    ])
    expect(countryAudit).toHaveLength(0)

    const missing = await service.updateCountry({
      id: randomUUID(),
      name: 'X',
      code: 'XX',
      timezone: 'UTC',
    })
    expect(missing.success).toBe(false)
    if (missing.success) return
    expect(missing.error.code).toBe('NOT_FOUND')
  })

  it('delete SET NULLs referencing users (FK semantics surfaced, D6): users_count honest first', async () => {
    actor.session = ADMIN()
    const list = await service.listCountries()
    if (!list.success) throw new Error('list failed')
    const target = list.data.find((c) => c.code === 'P8')!

    await conn.query(
      "SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'phase8-fixture'"
    )
    await conn.execute('UPDATE users SET country_id = ? WHERE id = ?', [target.id, operatorId])

    const withUsage = await service.listCountries()
    expect(withUsage.success).toBe(true)
    if (!withUsage.success) return
    expect(withUsage.data.find((c) => c.id === target.id)?.users_count).toBe(1)

    const del = await service.deleteCountry({ id: target.id })
    expect(del.success).toBe(true)

    const user = await q('SELECT country_id FROM users WHERE id = ?', [operatorId])
    expect(user[0]!.country_id).toBeNull() // SET NULL fired — no RESTRICT invented

    const gone = await service.deleteCountry({ id: target.id })
    expect(gone.success).toBe(false)
    if (gone.success) return
    expect(gone.error.code).toBe('NOT_FOUND')
  })

  it('matrix READ is open to any active session; ids are the REAL permission ids', async () => {
    actor.session = READER()
    const result = await service.getRolesMatrix()
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.permissions.length).toBeGreaterThanOrEqual(15)
    const roles = result.data.roles.find((r) => r.id === testRoleId)
    expect(roles?.permissions.sort()).toEqual([USERS_READ, LOGS_READ].sort())
  })

  it('setRolePermissions minimal diff: exactly the added/removed links audit; unchanged silent', async () => {
    actor.session = ADMIN()
    // from [USERS_READ, LOGS_READ] → [USERS_READ, MANAGE]: 1 delete + 1 create
    const result = await service.setRolePermissions({
      role_id: testRoleId,
      permission_ids: [USERS_READ, MANAGE_PERMISSION],
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    const role = result.data.roles.find((r) => r.id === testRoleId)
    expect(role?.permissions.sort()).toEqual([MANAGE_PERMISSION, USERS_READ].sort())

    const created = await auditActions('role_permissions', `${testRoleId}:${LOGS_READ}`)
    expect(created).toEqual(['create', 'delete']) // seeded by fixture create, removed by diff
    const added = await auditActions('role_permissions', `${testRoleId}:${MANAGE_PERMISSION}`)
    expect(added).toEqual(['create'])
    // unchanged link has NO second audit line beyond the fixture insert
    const kept = await auditActions('role_permissions', `${testRoleId}:${USERS_READ}`)
    expect(kept).toEqual(['create'])
  })

  it('unknown permission id → NOT_FOUND, tx rolled back (links untouched)', async () => {
    actor.session = ADMIN()
    const result = await service.setRolePermissions({
      role_id: testRoleId,
      permission_ids: [USERS_READ, randomUUID()],
    })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.code).toBe('NOT_FOUND')
    const links = await q('SELECT permission_id FROM role_permissions WHERE role_id = ?', [
      testRoleId,
    ])
    expect(links.map((l) => String(l.permission_id)).sort()).toEqual(
      [MANAGE_PERMISSION, USERS_READ].sort()
    )
  })

  it('self-lockout guard (D8): removing settings.manage from the actor’s own role → INVALID_STATE', async () => {
    lockoutRoleId = await insertRole(`${MARKER} Lockout`, [MANAGE_PERMISSION])
    actor.session = {
      userId: operatorId,
      roleId: lockoutRoleId,
      status: 'active',
      permissions: ['settings.manage'],
    } as never

    const blocked = await service.setRolePermissions({
      role_id: lockoutRoleId,
      permission_ids: [USERS_READ], // no settings.manage
    })
    expect(blocked.success).toBe(false)
    if (blocked.success) return
    expect(blocked.error.code).toBe('INVALID_STATE')

    // another role may still lose settings.manage (guard is role-scoped to the actor)
    const allowed = await service.setRolePermissions({
      role_id: testRoleId,
      permission_ids: [USERS_READ],
    })
    expect(allowed.success).toBe(true)
  })

  it('empty permission list is legal (full revocation), matrix reflects zero grants', async () => {
    actor.session = ADMIN()
    const result = await service.setRolePermissions({
      role_id: testRoleId,
      permission_ids: [],
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.roles.find((r) => r.id === testRoleId)?.permissions).toEqual([])
  })
})
