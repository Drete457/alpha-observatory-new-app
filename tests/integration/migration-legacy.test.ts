/**
 * The dev DB is never touched. The clone is dropped/recreated per run in beforeAll so
 * assertions are deterministic; afterAll leaves it (harmless, it IS the staging sandbox).
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import mysql, { type ExecuteValues, type RowDataPacket } from 'mysql2/promise'
import dotenv from 'dotenv'
import { loadFirebaseExport } from '@/server/migration/loader'
import { runLegacyMigration } from '@/server/migration/engine'
import { validateMigration, validationOk } from '@/server/migration/validate'
import type { MigrationIdMaps, MigrationState } from '@/server/migration/types'

function resolveStagingUrl(): string | null {
  for (const file of ['.env.local', '.env']) {
    const full = path.join(process.cwd(), file)
    if (existsSync(full)) dotenv.config({ path: full })
  }
  const base = process.env.MIGRATION_DATABASE_URL
  if (!base) return null
  try {
    const url = new URL(base)
    if (url.pathname === '/app_database') url.pathname = '/app_database_migration'
    return url.toString()
  } catch {
    return null
  }
}

const stagingUrl = resolveStagingUrl()
const FIXTURE_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'firebase-export')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const tmpDir = path.join(os.tmpdir(), `zzp11-run-${Date.now()}`)
const statePath = path.join(tmpDir, 'migration-state.json')

describe.skipIf(!stagingUrl)('migrate-legacy against staging clone (Phase 11)', () => {
  let pool: mysql.Pool
  let maps: MigrationIdMaps
  let report: Awaited<ReturnType<typeof runLegacyMigration>>

  /** Generic is the ROW ARRAY type, e.g. q<Array<{ n: number }>>(...). */
  async function q<T>(sql: string, params: unknown[] = []): Promise<T> {
    const conn = await pool.getConnection()
    try {
      const [rows] = await conn.execute<RowDataPacket[]>(sql, params as ExecuteValues)
      return rows as unknown as T
    } finally {
      conn.release()
    }
  }

  beforeAll(async () => {
    // rebuild the staging sandbox from the frozen dev schema (deterministic start).
    execFileSync('pnpm', ['exec', 'tsx', 'scripts/staging-db.ts'], {
      cwd: process.cwd(),
      stdio: 'pipe',
      env: { ...process.env },
    })
    pool = await mysql.createPool({
      uri: stagingUrl!,
      connectionLimit: 1,
      multipleStatements: false,
      timezone: 'Z',
    })
    execFileSync('pnpm', ['exec', 'tsx', 'scripts/seed.ts'], {
      cwd: process.cwd(),
      stdio: 'pipe',
      env: { ...process.env, MIGRATION_DATABASE_URL: stagingUrl! },
    })
    maps = {}
    const source = loadFirebaseExport(FIXTURE_DIR)
    report = await runLegacyMigration({
      source,
      pool,
      dryRun: false,
      maps,
      sourceDir: FIXTURE_DIR,
      log: () => {},
    })
    // persist like the script does, then re-read — proving the file contract.
    const state: MigrationState = {
      version: 1,
      generated_at: new Date().toISOString(),
      source_dir: FIXTURE_DIR,
      maps,
    }
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(statePath, JSON.stringify(state, null, 2))
  }, 180_000)

  afterAll(async () => {
    await pool?.end()
  })

  it('run finished with ZERO errors and zero validation FAILs', async () => {
    expect(report.errors).toEqual([])
    const source = loadFirebaseExport(FIXTURE_DIR)
    const fresh = await validateMigration({
      pool,
      source,
      maps: JSON.parse(readFileSync(statePath, 'utf8')).maps,
      report,
      sampleSize: 10,
    })
    const failed = fresh.filter((c) => c.status === 'FAIL')
    expect(failed.map((f) => `${f.name}: ${f.detail}`)).toEqual([])
    expect(validationOk(fresh)).toBe(true)
  })

  it('users: capitalized names, lowercased emails, enum/status normalization', async () => {
    const rows = await q<Array<Record<string, unknown>>>(
      'SELECT full_name, email, status, gender, group_age, contact_type, role_id FROM users ORDER BY created_at'
    )
    const byEmail = new Map(rows.map((r) => [r.email as string, r]))
    expect(byEmail.get('joao.silva@alpha.test')).toMatchObject({
      full_name: 'João da Silva',
      status: 'active',
      gender: 'male',
      group_age: '18-25',
      contact_type: 'volunteer',
    })
    expect(byEmail.get('maria.oliveira@alpha.test')?.full_name).toBe('Maria de Oliveira')
    // unknown role Admin→(seed Admin exists) and 'Nope'→Read default:
    const roleNames = new Map(
      (await q<Array<{ id: string; name: string }>>('SELECT id, name FROM roles')).map((r) => [
        r.id,
        r.name,
      ])
    )
    expect(roleNames.get(byEmail.get('joao.silva@alpha.test')!.role_id as string)).toBe('Admin')
    expect(roleNames.get(byEmail.get('pedro.van-berg@alpha.test')!.role_id as string)).toBe('Read')
    // weird status → inactive; custom migrated role resolved by name
    expect(byEmail.get('pedro.van-berg@alpha.test')).toMatchObject({
      status: 'inactive',
      gender: null,
      group_age: '50+',
    })
    expect(roleNames.get(byEmail.get('anna.bianchi@alpha.test')!.role_id as string)).toBe(
      'Ambit Coordinator'
    )
    expect(byEmail.get('carlos.costa@alpha.test')?.status).toBe('suspended')
  })

  it('users pass-2: self references resolved, orphans NULL, legacy dates pinned', async () => {
    const joao = maps.users['fb_u_001']
    const maria = maps.users['fb_u_002']
    const pedro = maps.users['fb_u_003']
    const rows = await q<Array<Record<string, unknown>>>(
      'SELECT id, followed_by_id, contacted_by_id, created_by_id, deleted_by_id, deleted_at, email_verified, first_activity_date, created_at, updated_at FROM users WHERE id IN (?, ?, ?)',
      [joao, maria, pedro]
    )
    const byId = new Map(rows.map((r) => [r.id as string, r]))
    expect(byId.get(joao)?.followed_by_id).toBe(maria)
    expect(byId.get(joao)?.contacted_by_id).toBe(pedro)
    expect(byId.get(joao)?.created_by_id).toBe(maria)
    expect(byId.get(pedro)?.followed_by_id).toBeNull() // fb_missing_user orphan
    expect(byId.get(pedro)?.email_verified).toBeNull()
    // nanosecond precision preserved: 1690000000.123456789 → ...16000s of the day + .123
    const fad = byId.get(joao)?.first_activity_date as Date
    expect(fad.toISOString()).toBe('2023-07-22T04:26:40.123Z')
    expect((byId.get(joao)?.created_at as Date).toISOString()).toBe('2023-03-28T10:40:00.000Z')
    expect((byId.get(joao)?.updated_at as Date).toISOString()).toBe('2023-09-01T10:20:30.000Z')
    expect(byId.get(pedro)?.deleted_at).toBeNull()
    const carlos = maps.users['fb_u_005']
    const carlosRow = (
      await q<Array<Record<string, unknown>>>(
        'SELECT deleted_at, deleted_by_id FROM users WHERE id = ?',
        [carlos]
      )
    )[0]
    expect((carlosRow!.deleted_at as Date).toISOString()).toBe('2023-12-01T00:00:00.000Z')
    expect(carlosRow!.deleted_by_id).toBe(maria)
  })

  it('user_media + user_social child tables normalized (dedupe, lowercase, handles)', async () => {
    const joao = maps.users['fb_u_001']
    const maria = maps.users['fb_u_002']
    const media = await q<Array<{ media_type: string }>>(
      'SELECT media_type FROM user_media WHERE user_id = ? ORDER BY media_type',
      [joao]
    )
    expect(media.map((m) => m.media_type)).toEqual(['email', 'whatsapp'])
    const social = await q<Array<{ platform: string; handle: string | null }>>(
      'SELECT platform, handle FROM user_social WHERE user_id IN (?, ?) ORDER BY platform',
      [joao, maria]
    )
    expect(social).toEqual(
      expect.arrayContaining([
        { platform: 'instagram', handle: '@maria' },
        { platform: 'facebook', handle: null },
        { platform: 'twitter', handle: null },
      ])
    )
    // joao (social string array) stores handle NULL; maria (socialInfo) stores the handle.
    const joaoSocial = await q<Array<{ platform: string; handle: string | null }>>(
      'SELECT platform, handle FROM user_social WHERE user_id = ? ORDER BY platform',
      [joao]
    )
    expect(joaoSocial).toEqual([
      { platform: 'instagram', handle: null },
      { platform: 'twitter', handle: null },
    ])
  })

  it('countries: natural-key reuse vs insert; bad tz → UTC fallback', async () => {
    const codes = (
      await q<Array<{ code: string; timezone: string }>>(
        'SELECT code, timezone FROM settings_countries ORDER BY code'
      )
    ).map((c) => `${c.code}:${c.timezone}`)
    expect(codes).toContain('PT:Europe/Lisbon')
    expect(codes).toContain('IT:Europe/Rome')
    // BE is outside the seeded starter countries → inserted with the UTC fallback
    // (FR would collide with the seed's natural key and keep Europe/Paris by design).
    expect(codes).toContain('BE:UTC') // Invalid/Zone → UTC + warning
    expect(codes.some((c) => c.startsWith('NR:'))).toBe(true) // Mars tz → UTC
    // no duplicate codes
    const dup = await q<Array<{ n: number }>>(
      'SELECT COUNT(*) n FROM (SELECT code FROM settings_countries GROUP BY code HAVING COUNT(*)>1) d'
    )
    expect(Number(dup[0]!.n)).toBe(0)
  })

  it('activities: type auto-create + fallback title/date; participant dedupe + orphans', async () => {
    const a2 = maps.activities['fb_a_002']
    const rows = await q<Array<Record<string, unknown>>>(
      'SELECT a.title, a.created_by_id, a.deleted_by_id, t.name type_name FROM activities a JOIN activity_types t ON t.id=a.activity_type_id WHERE a.id = ?',
      [a2]
    )
    expect(rows[0]).toMatchObject({ title: 'Town Hall Outreach', created_by_id: null }) // orphaned ref stays NULL
    expect(rows[0]?.type_name).toBe('Town Hall Outreach')
    const counts = await q<Array<{ n: number }>>(
      'SELECT COUNT(*) n FROM activity_participants WHERE activity_id = ?',
      [maps.activities['fb_a_001']]
    )
    // embedded had fb_u_002 twice + fb_u_006 (orphan user) → 2 inserted
    expect(Number(counts[0]!.n)).toBe(2)
    const warn = report.warnings.find((w) => w.action === 'duplicate_kept_first')
    expect(warn).toBeDefined()
    expect(report.summary.activity_participants?.migrated).toBe(4) // a1:2 + a2/p1:1 + a3/p4:1
  })

  it('reception entries: invalid entryDate error-free path (all valid) + orphan user NULL', async () => {
    const r4 = maps.reception_entries['fb_r_004']
    const row = (
      await q<Array<Record<string, unknown>>>(
        'SELECT user_id, created_by_id, entry_date FROM reception_entries WHERE id = ?',
        [r4]
      )
    )[0]
    expect(row?.user_id).toBeNull()
    expect(row?.created_by_id).toBeNull()
  })

  it('pending registrations: normalization + ip/timezone hygiene + lookups', async () => {
    const pr1 = maps.pending_registrations['fb_pr_001']
    const row = (
      await q<Array<Record<string, unknown>>>(
        'SELECT full_name, email, ip_address, gender, contact_type, followed_by_id FROM pending_registrations WHERE id = ?',
        [pr1]
      )
    )[0]
    expect(row).toMatchObject({
      full_name: 'Lucia Moreno',
      email: 'lucia.moreno@example.test',
      ip_address: '203.0.113.7',
      gender: 'female',
      contact_type: 'beneficiary',
    })
    expect(row?.followed_by_id).toBe(maps.users['fb_u_001'])
  })

  it('audit trail: trigger rows written with user_agent marker for every migrated table', async () => {
    for (const table of [
      'users',
      'activities',
      'activity_participants',
      'reception_entries',
      'pending_registrations',
      'settings_generic',
      'activity_types',
    ]) {
      const rows = await q<Array<{ n: number }>>(
        "SELECT COUNT(*) n FROM audit_logs WHERE entity_type = ? AND user_agent = 'import'",
        [table]
      )
      const n = Number(rows[0]!.n)
      expect(n, table).toBeGreaterThanOrEqual(report.summary[table]?.migrated ?? 0)
      // user_id must be machine-attributed NULL
      const attributed = await q<Array<{ n: number }>>(
        "SELECT COUNT(*) n FROM audit_logs WHERE entity_type = ? AND user_agent = 'import' AND user_id IS NOT NULL",
        [table]
      )
      expect(Number(attributed[0]!.n), table).toBe(0)
    }
  })

  it('settings_generic types inferred correctly', async () => {
    const rows = await q<Array<{ id: string; type: string }>>(
      'SELECT id, type FROM settings_generic ORDER BY id'
    )
    const byId = new Map(rows.map((r) => [r.id, r.type]))
    expect(byId.get('ambit_week_start')).toBe('string')
    expect(byId.get('export_max_rows')).toBe('number')
    expect(byId.get('feature_ical')).toBe('boolean')
    expect(byId.get('report_template')).toBe('json')
    // "integer-ish" is not a contract type -> inferred from the JSON value (string "42")
    expect(byId.get('broken_type')).toBe('string')
  })

  it('IDEMPOTENCE: re-run from the persisted state file → everything skipped, zero new rows', async () => {
    const before = await q<Array<{ n: number }>>('SELECT COUNT(*) n FROM users')
    const auditTotalBeforeRerun = await q<Array<{ n: number }>>(
      "SELECT COUNT(*) n FROM audit_logs WHERE user_agent = 'import'"
    ).then((r) => Number(r[0]!.n))
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as MigrationState
    const report2 = await runLegacyMigration({
      source: loadFirebaseExport(FIXTURE_DIR),
      pool,
      dryRun: false,
      maps: persisted.maps,
      sourceDir: FIXTURE_DIR,
      log: () => {},
    })
    expect(report2.errors).toEqual([])
    expect(report2.summary.users?.migrated).toBe(0)
    expect(report2.summary.users?.skipped).toBe(5)
    expect(report2.summary.activities?.migrated).toBe(0)
    const after = await q<Array<{ n: number }>>('SELECT COUNT(*) n FROM users')
    expect(Number(after[0]!.n)).toBe(Number(before[0]!.n))
    // audit: nothing was written on the re-run, so import-marker counts must not grow.
    const auditTotalAfterRerun = await q<Array<{ n: number }>>(
      "SELECT COUNT(*) n FROM audit_logs WHERE user_agent = 'import'"
    ).then((r) => Number(r[0]!.n))
    expect(auditTotalAfterRerun).toBe(auditTotalBeforeRerun)
  })

  it('state file maps are uuid-shaped and cover every migrated table', () => {
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as MigrationState
    expect(state.version).toBe(1)
    for (const table of [
      'users',
      'settings_countries',
      'activities',
      'reception_entries',
      'pending_registrations',
    ]) {
      const ids = Object.values(state.maps[table] ?? {})
      expect(ids.length, table).toBeGreaterThan(0)
      for (const id of ids) expect(id, table).toMatch(UUID)
    }
    expect(Object.values(state.maps.settings_generic ?? {})).toContain('ambit_week_start')
  })

  it('all migrated user emails are unique and lowercase (validation #4 + contract)', async () => {
    const emails = await q<Array<{ email: string }>>(
      "SELECT email FROM users WHERE email LIKE '%@alpha.test'"
    )
    const list = emails.map((e) => e.email)
    expect(new Set(list).size).toBe(list.length)
    for (const email of list) expect(email).toBe(email.toLowerCase())
  })
})
