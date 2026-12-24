import type { ExecuteValues, Pool, RowDataPacket } from 'mysql2/promise'
import type { FirebaseExport, MigrationIdMaps, MigrationReport, ValidationCheck } from './types'
import {
  CONTACT_TYPE_VALUES,
  GENDER_VALUES,
  GROUP_AGE_VALUES,
  PENDING_STATUS_VALUES,
  SETTING_TYPES,
  USER_STATUS_VALUES,
  capitalizeName,
  normalizeEmail,
  normalizeMediaList,
  normalizeUserStatus,
} from './transform'

/** Generic is the ROW ARRAY type, e.g. q<Array<{ n: number }>>(...). */
async function q<T>(pool: Pool, sql: string, params: unknown[] = []): Promise<T> {
  const conn = await pool.getConnection()
  try {
    const [rows] = await conn.execute<RowDataPacket[]>(sql, params as ExecuteValues)
    return rows as unknown as T
  } finally {
    conn.release()
  }
}

function check(name: string, status: ValidationCheck['status'], detail: string): ValidationCheck {
  return { name, status, detail }
}

async function countQuery(pool: Pool, table: string): Promise<number> {
  const rows = await q<Array<{ n: number }>>(pool, `SELECT COUNT(*) AS n FROM \`${table}\``)
  return Number(rows[0]?.n ?? -1)
}

// ---------------------------------------------------------------------------
// 1. counts
// ---------------------------------------------------------------------------

/**
 * Expected = rows the id map can account for (migrated + reused by natural key), because
 * skipped/duplicate rows legitimately point at existing records. DB total >= expected is
 * the honest invariant (runtime rows may exist on top in a live database).
 */
async function validateCounts(
  pool: Pool,
  source: FirebaseExport,
  maps: MigrationIdMaps
): Promise<ValidationCheck> {
  const tables: Array<[string, string, number]> = [
    ['settings_countries', 'settings_countries', source.settingsCountries.length],
    ['users', 'users', source.users.length],
    ['activities', 'activities', source.activities.length],
    ['reception_entries', 'reception_entries', source.receptionEntries.length],
    ['pending_registrations', 'pending_registrations', source.pendingRegistrations.length],
    ['settings_generic', 'settings_generic', source.settingsGeneric.length],
  ]
  const details: string[] = []
  let failed = false
  for (const [label, mapKey, total] of tables) {
    const mapped = Object.keys(maps[mapKey] ?? {}).length
    const dbTotal = await countQuery(pool, label)
    // rows skipped for VALID reasons (bad email, dup export email, missing name) are NOT
    // expected in the DB: expected = mapped ids.
    if (dbTotal < mapped) {
      failed = true
      details.push(`${label}: db=${dbTotal} < mapped=${mapped} (export total ${total})`)
    } else {
      details.push(`${label}: db=${dbTotal} mapped=${mapped}/${total}`)
    }
  }
  return check('counts', failed ? 'FAIL' : 'PASS', details.join(' | '))
}

interface SampleRow {
  id: string
  full_name: string
  email: string
  status: string
  gender: string | null
  group_age: string | null
  contact_type: string | null
  occupation: string | null
  local_hour: string | null
  media_contacted: unknown
  role_id: string
}

async function validateUserSampling(
  pool: Pool,
  source: FirebaseExport,
  maps: MigrationIdMaps,
  sampleSize = 10
): Promise<ValidationCheck> {
  const userMap = maps.users ?? {}
  const byId = new Map(source.users.map((u) => [u.id, u]))
  const allIds = Object.keys(userMap)
  const stride = Math.max(1, Math.ceil(allIds.length / Math.max(1, sampleSize)))
  const targets = allIds.filter((_, i) => i % stride === 0).slice(0, sampleSize)
  if (targets.length === 0) {
    return check('sampling.users', 'SKIP', 'no migrated users to sample')
  }
  const rolesByName = new Map<string, string>()
  for (const r of await q<Array<{ id: string; name: string }>>(
    pool,
    'SELECT `id`, `name` FROM `roles`'
  )) {
    rolesByName.set(r.id, r.name.toLowerCase())
  }
  const mismatches: string[] = []
  let compared = 0
  for (const firebaseId of targets) {
    const legacy = byId.get(firebaseId)
    const rowId = userMap[firebaseId]
    if (!legacy) continue
    const rows = await q<SampleRow[]>(
      pool,
      'SELECT `id`, `full_name`, `email`, `status`, `gender`, `group_age`, `contact_type`, `occupation`, `local_hour`, `media_contacted`, `role_id` FROM `users` WHERE `id` = ?',
      [rowId]
    )
    const db = rows[0]
    if (!db) {
      mismatches.push(`${firebaseId}: row ${rowId} missing`)
      continue
    }
    compared += 1
    const expect = {
      full_name: capitalizeName(legacy.name),
      email: normalizeEmail(legacy.email),
      status: normalizeUserStatus(legacy.status).value ?? 'active',
      occupation: (typeof legacy.occupation === 'string' && legacy.occupation.trim()) || null,
    }
    if (expect.full_name !== null && db.full_name !== expect.full_name) {
      mismatches.push(`${firebaseId}: full_name "${db.full_name}" != "${expect.full_name}"`)
    }
    if (db.email !== expect.email) mismatches.push(`${firebaseId}: email mismatch`)
    if (db.status !== expect.status) mismatches.push(`${firebaseId}: status mismatch`)
    const roleRaw =
      typeof legacy.role === 'string' && legacy.role.trim()
        ? legacy.role.trim().toLowerCase()
        : null
    if (roleRaw) {
      const dbRole = rolesByName.get(db.role_id)
      if (dbRole !== undefined && dbRole !== roleRaw && dbRole !== 'read') {
        mismatches.push(`${firebaseId}: role "${dbRole}" unexpected for "${roleRaw}"`)
      }
    }
    const expectedMedia = normalizeMediaList(legacy.mediaContacted)
    const storedMedia = Array.isArray(db.media_contacted)
      ? (db.media_contacted as string[])
      : typeof db.media_contacted === 'string'
        ? (JSON.parse(db.media_contacted) as string[])
        : []
    if (JSON.stringify([...expectedMedia].sort()) !== JSON.stringify([...storedMedia].sort())) {
      mismatches.push(`${firebaseId}: media_contacted differs`)
    }
  }
  return check(
    'sampling.users',
    mismatches.length === 0 ? 'PASS' : 'FAIL',
    mismatches.length === 0
      ? `${compared} records compared field-by-field (cap ${sampleSize})`
      : mismatches.slice(0, 10).join(' | ')
  )
}

// ---------------------------------------------------------------------------
// 3-6. integrity / uniqueness / enums / dates (SQL-side)
// ---------------------------------------------------------------------------

const FK_COLUMNS: Array<[string, string, string, string]> = [
  // table, column, referenced table, referenced column
  ['users', 'followed_by_id', 'users', 'id'],
  ['users', 'contacted_by_id', 'users', 'id'],
  ['users', 'created_by_id', 'users', 'id'],
  ['users', 'deleted_by_id', 'users', 'id'],
  ['users', 'country_id', 'settings_countries', 'id'],
  ['users', 'role_id', 'roles', 'id'],
  ['user_media', 'user_id', 'users', 'id'],
  ['user_social', 'user_id', 'users', 'id'],
  ['activities', 'activity_type_id', 'activity_types', 'id'],
  ['activities', 'created_by_id', 'users', 'id'],
  ['activities', 'deleted_by_id', 'users', 'id'],
  ['activity_participants', 'activity_id', 'activities', 'id'],
  ['activity_participants', 'user_id', 'users', 'id'],
  ['activity_participants', 'added_by_id', 'users', 'id'],
  ['reception_entries', 'user_id', 'users', 'id'],
  ['reception_entries', 'created_by_id', 'users', 'id'],
  ['pending_registrations', 'followed_by_id', 'users', 'id'],
  ['pending_registrations', 'contacted_by_id', 'users', 'id'],
  ['pending_registrations', 'country_id', 'settings_countries', 'id'],
  ['pending_registrations', 'role_id', 'roles', 'id'],
  ['pending_registrations', 'reviewed_by_id', 'users', 'id'],
  ['pending_registrations', 'promoted_to_user_id', 'users', 'id'],
  ['settings_generic', 'updated_by_id', 'users', 'id'],
]

async function validateForeignKeys(pool: Pool): Promise<ValidationCheck> {
  const offenders: string[] = []
  for (const [table, column, refTable, refColumn] of FK_COLUMNS) {
    const rows = await q<Array<{ n: number }>>(
      pool,
      `SELECT COUNT(*) AS n FROM \`${table}\` t
        LEFT JOIN \`${refTable}\` r ON t.\`${column}\` = r.\`${refColumn}\`
       WHERE t.\`${column}\` IS NOT NULL AND r.\`${refColumn}\` IS NULL`
    )
    const n = Number(rows[0]?.n ?? 0)
    if (n > 0) offenders.push(`${table}.${column}=${n}`)
  }
  return check(
    'foreign_keys',
    offenders.length === 0 ? 'PASS' : 'FAIL',
    offenders.length === 0 ? `${FK_COLUMNS.length} reference columns clean` : offenders.join(', ')
  )
}

async function validateUniqueness(pool: Pool): Promise<ValidationCheck> {
  const dupEmails = await q<Array<{ n: number }>>(
    pool,
    'SELECT COUNT(*) AS n FROM (SELECT `email` FROM `users` GROUP BY `email` HAVING COUNT(*) > 1) d'
  )
  const dupParticipants = await q<Array<{ n: number }>>(
    pool,
    'SELECT COUNT(*) AS n FROM (SELECT `activity_id`, `user_id` FROM `activity_participants` GROUP BY `activity_id`, `user_id` HAVING COUNT(*) > 1) d'
  )
  const dupPending = await q<Array<{ n: number }>>(
    pool,
    "SELECT COUNT(*) AS n FROM (SELECT `email` FROM `pending_registrations` WHERE `status` = 'pending' GROUP BY `email` HAVING COUNT(*) > 1) d"
  )
  const fails = [
    Number(dupEmails[0]?.n ?? 0),
    Number(dupParticipants[0]?.n ?? 0),
    Number(dupPending[0]?.n ?? 0),
  ]
  return check(
    'uniqueness',
    fails.every((n) => n === 0) ? 'PASS' : 'FAIL',
    `dup emails=${fails[0]} dup participants=${fails[1]} dup pending emails=${fails[2]}`
  )
}

async function validateEnums(pool: Pool): Promise<ValidationCheck> {
  const checks: Array<[string, string, readonly string[]]> = [
    ['users', 'gender', GENDER_VALUES],
    ['users', 'group_age', GROUP_AGE_VALUES],
    ['users', 'contact_type', CONTACT_TYPE_VALUES],
    ['users', 'status', USER_STATUS_VALUES],
    ['pending_registrations', 'status', PENDING_STATUS_VALUES],
    ['settings_generic', 'type', SETTING_TYPES],
  ]
  const offenders: string[] = []
  for (const [table, column, values] of checks) {
    const placeholders = values.map(() => '?').join(',')
    const rows = await q<Array<{ n: number }>>(
      pool,
      `SELECT COUNT(*) AS n FROM \`${table}\` WHERE \`${column}\` IS NOT NULL AND \`${column}\` NOT IN (${placeholders})`,
      [...values]
    )
    const n = Number(rows[0]?.n ?? 0)
    if (n > 0) offenders.push(`${table}.${column}=${n}`)
  }
  return check(
    'enums',
    offenders.length === 0 ? 'PASS' : 'FAIL',
    offenders.length === 0 ? `${checks.length} enum columns valid` : offenders.join(', ')
  )
}

async function validateDates(pool: Pool): Promise<ValidationCheck> {
  const noCreated = await q<Array<{ n: number }>>(
    pool,
    'SELECT COUNT(*) AS n FROM `users` WHERE `created_at` IS NULL OR `updated_at` IS NULL'
  )
  const reversed = await q<Array<{ n: number }>>(
    pool,
    'SELECT COUNT(*) AS n FROM `users` WHERE `updated_at` < `created_at`'
  )
  const future = await q<Array<{ n: number }>>(
    pool,
    'SELECT COUNT(*) AS n FROM `activities` WHERE `activity_date` IS NULL'
  )
  const bad = [Number(noCreated[0]?.n ?? 0), Number(reversed[0]?.n ?? 0), Number(future[0]?.n ?? 0)]
  return check(
    'dates',
    bad.every((n) => n === 0) ? 'PASS' : 'FAIL',
    `null user timestamps=${bad[0]} updated<created=${bad[1]} null activity_date=${bad[2]}`
  )
}

// ---------------------------------------------------------------------------
// 7. audit + 8. orphans
// ---------------------------------------------------------------------------

async function validateAudit(ctx: {
  pool: Pool
  report: MigrationReport
}): Promise<ValidationCheck> {
  const audited = [
    'users',
    'activities',
    'activity_participants',
    'reception_entries',
    'pending_registrations',
    'settings_generic',
    'activity_types',
    'role_permissions',
  ]
  const perTable: string[] = []
  let failed = false
  for (const table of audited) {
    const summary = ctx.report.summary[table]
    if (!summary || summary.migrated === 0) continue
    const rows = await q<Array<{ n: number }>>(
      ctx.pool,
      "SELECT COUNT(*) AS n FROM `audit_logs` WHERE `entity_type` = ? AND `user_agent` = 'import'",
      [table]
    )
    const n = Number(rows[0]?.n ?? 0)
    perTable.push(`${table}=${n}`)
    if (n < summary.migrated) {
      failed = true
      perTable[perTable.length - 1] += '<expected'
    }
  }
  return check(
    'audit_imports',
    perTable.length === 0 ? 'SKIP' : failed ? 'FAIL' : 'PASS',
    perTable.length === 0
      ? 'no audited rows migrated'
      : `rows with user_agent='import': ${perTable.join(', ')}`
  )
}

async function validateOrphans(pool: Pool, report: MigrationReport): Promise<ValidationCheck> {
  const violations: string[] = []
  for (const orphan of report.orphans) {
    if (orphan.action !== 'set_to_null') continue
    if (orphan.record_id === '-') continue // participant with unknown activity: never inserted
    const rows = await q<Array<Record<string, unknown>>>(
      pool,
      `SELECT \`${orphan.field}\` AS v FROM \`${orphan.table}\` WHERE \`id\` = ?`,
      [orphan.record_id]
    )
    if (rows.length === 0) continue // row itself skipped — reported as orphan context
    const value = rows[0]!.v
    if (value !== null && value !== undefined) {
      violations.push(`${orphan.table}.${orphan.field}=${orphan.record_id} not NULL`)
    }
  }
  return check(
    'orphans',
    violations.length === 0 ? 'PASS' : 'FAIL',
    violations.length === 0
      ? `${report.orphans.length} reported orphan references are NULL in the DB`
      : violations.join(', ')
  )
}

// ---------------------------------------------------------------------------
// entry
// ---------------------------------------------------------------------------

export interface ValidateOptions {
  pool: Pool
  source: FirebaseExport
  maps: MigrationIdMaps
  report: MigrationReport
  sampleSize?: number
}

export async function validateMigration(options: ValidateOptions): Promise<ValidationCheck[]> {
  const { pool, source, maps, report } = options
  const checks: ValidationCheck[] = []
  checks.push(await validateCounts(pool, source, maps))
  checks.push(await validateUserSampling(pool, source, maps, options.sampleSize ?? 10))
  checks.push(await validateForeignKeys(pool))
  checks.push(await validateUniqueness(pool))
  checks.push(await validateEnums(pool))
  checks.push(await validateDates(pool))
  checks.push(await validateAudit({ pool, report }))
  checks.push(await validateOrphans(pool, report))
  return checks
}

export function validationOk(checks: ValidationCheck[]): boolean {
  return checks.every((c) => c.status !== 'FAIL')
}
