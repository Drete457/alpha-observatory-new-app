import { randomUUID } from 'node:crypto'
import type { ExecuteValues, Pool, RowDataPacket } from 'mysql2/promise'
import { SEED_ACTIVITY_TYPES, SEED_PERMISSIONS, SEED_ROLES } from '@/server/rbac/seed'
import type { FirebaseExport, MigrationIdMaps, MigrationReport } from './types'
import { emptyReport, emptyTableSummary } from './types'
import {
  capitalizeName,
  convertTimestamp,
  isoToMysql,
  isValidIp,
  isValidTimezone,
  normalizeContactType,
  normalizeCountryCode,
  normalizeEmail,
  normalizeGender,
  normalizeGenericSetting,
  normalizeGroupAge,
  normalizeImageUrl,
  normalizeMediaList,
  normalizePendingStatus,
  normalizeSocialEntries,
  normalizeUserStatus,
  trimToNull,
} from './transform'
import { logger } from '@/lib/logger'

// ---------------------------------------------------------------------------
// plumbing
// ---------------------------------------------------------------------------

type Exec = (sql: string, params?: unknown[]) => Promise<void>
/** Generic is the ROW ARRAY type, e.g. Query<Array<{ id: string }>>. */
type Query = <T>(sql: string, params?: unknown[]) => Promise<T>

interface Ctx {
  pool: Pool | null // null in dry-run
  dryRun: boolean
  maps: MigrationIdMaps
  report: MigrationReport
  /** run instant as mysql DATETIME literal, used for NOT NULL timestamp fallbacks. */
  runNow: string
  log: (message: string) => void
}

function mapFor(ctx: Ctx, table: string): Record<string, string> {
  const existing = ctx.maps[table]
  if (existing) return existing
  const created: Record<string, string> = {}
  ctx.maps[table] = created
  return created
}

function summaryFor(ctx: Ctx, table: string): MigrationReport['summary'][string] {
  const existing = ctx.report.summary[table]
  if (existing) return existing
  const created = emptyTableSummary()
  ctx.report.summary[table] = created
  return created
}

function addOrphan(ctx: Ctx, table: string, recordId: string, field: string, missingId: string) {
  ctx.report.orphans.push({
    table,
    record_id: recordId,
    field,
    missing_firebase_id: missingId,
    action: 'set_to_null',
  })
  summaryFor(ctx, table).orphans += 1
}

function addWarning(
  ctx: Ctx,
  table: string,
  recordId: string,
  field: string,
  value: unknown,
  action: string
) {
  ctx.report.warnings.push({ table, record_id: recordId, field, value, action })
  summaryFor(ctx, table).warnings += 1
}

function addError(ctx: Ctx, table: string, recordId: string, error: string) {
  ctx.report.errors.push({ table, record_id: recordId, error })
  summaryFor(ctx, table).errors += 1
}

/** Timestamp column value: ISO→mysql literal; present-but-unparseable → warn + null. */
function tsColumn(
  ctx: Ctx,
  table: string,
  recordId: string,
  field: string,
  raw: unknown
): string | null {
  if (raw === null || raw === undefined) return null
  const iso = convertTimestamp(raw)
  if (iso === null) {
    addWarning(ctx, table, recordId, field, raw, 'set_to_null')
    return null
  }
  return isoToMysql(iso)
}

/** NOT NULL timestamp fallback: run timestamp + warning (mapping principle 7). */
function tsColumnRequired(
  ctx: Ctx,
  table: string,
  recordId: string,
  field: string,
  raw: unknown
): string {
  return tsColumn(ctx, table, recordId, field, raw) ?? ctx.runNow
}

async function inTx(ctx: Ctx, fn: (exec: Exec, query: Query) => Promise<void>): Promise<void> {
  if (ctx.dryRun || ctx.pool === null) {
    const noopExec: Exec = async () => {}
    const emptyQuery: Query = async <T>() => [] as unknown as T
    await fn(noopExec, emptyQuery)
    return
  }
  const conn = await ctx.pool.getConnection()
  try {
    await conn.beginTransaction()
    await conn.query("SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'import'")
    await fn(
      async (sql, params = []) => {
        await conn.execute(sql, params as ExecuteValues)
      },
      async <T>(sql: string, params: unknown[] = []) => {
        const [rows] = await conn.execute<RowDataPacket[]>(sql, params as ExecuteValues)
        return rows as unknown as T
      }
    )
    await conn.commit()
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    conn.release()
  }
}

/** firebase user id → migrated uuid; unknown non-empty reference → NULL + orphan entry. */
function resolveUserRef(
  ctx: Ctx,
  table: string,
  recordId: string,
  field: string,
  raw: unknown
): string | null {
  const key = trimToNull(raw)
  if (key === null) return null
  const id = mapFor(ctx, 'users')[key]
  if (!id) {
    addOrphan(ctx, table, recordId, field, key)
    return null
  }
  return id
}

interface CountryLookups {
  byCode: Map<string, string>
  byName: Map<string, string>
}

async function migrateSettingsCountries(ctx: Ctx, source: FirebaseExport): Promise<CountryLookups> {
  const table = 'settings_countries'
  const summary = summaryFor(ctx, table)
  const byCode = new Map<string, string>()
  const byName = new Map<string, string>()
  summary.total = source.settingsCountries.length

  await inTx(ctx, async (exec, query) => {
    for (const row of await query<Array<{ id: string; code: string; name: string }>>(
      'SELECT `id`, `code`, `name` FROM `settings_countries`'
    )) {
      byCode.set(row.code.toUpperCase(), row.id)
      byName.set(row.name.trim().toLowerCase(), row.id)
    }
    const map = mapFor(ctx, table)
    for (const c of source.settingsCountries) {
      if (map[c.id]) {
        summary.skipped += 1
        continue
      }
      const code = normalizeCountryCode(c.code)
      if (code === null) {
        addError(ctx, table, c.id, `invalid country code (needs ISO-2): ${JSON.stringify(c.code)}`)
        continue
      }
      const existing = byCode.get(code) ?? byName.get(trimToNull(c.name, 150)?.toLowerCase() ?? '')
      if (existing) {
        // Natural-key reuse (seed overlap): the firebase row points at the existing DB country.
        map[c.id] = existing
        summary.skipped += 1
        continue
      }
      const name = trimToNull(c.name, 150)
      let timezone = trimToNull(c.timezone, 100)
      if (!isValidTimezone(timezone)) {
        addWarning(ctx, table, c.id, 'timezone', c.timezone ?? null, 'set_to_UTC')
        timezone = 'UTC'
      }
      const id = randomUUID()
      await exec(
        'INSERT INTO `settings_countries` (`id`, `name`, `code`, `timezone`, `is_active`) VALUES (?, ?, ?, ?, ?)',
        [id, name ?? code, code, timezone, c.isActive === false ? 0 : 1]
      )
      map[c.id] = id
      byCode.set(code, id)
      if (name) byName.set(name.toLowerCase(), id)
      summary.migrated += 1
    }
  })
  return { byCode, byName }
}

interface Lookups {
  countries: CountryLookups
  rolesByName: Map<string, string>
}

async function migrateRoles(ctx: Ctx, source: FirebaseExport): Promise<Lookups> {
  const table = 'roles'
  const summary = summaryFor(ctx, table)
  const linksSummary = summaryFor(ctx, 'role_permissions')
  const rolesByName = new Map<string, string>()
  const permissionsByKey = new Map<string, string>()
  summary.total = source.roles.length

  await inTx(ctx, async (exec, query) => {
    for (const r of await query<Array<{ id: string; name: string }>>(
      'SELECT `id`, `name` FROM `roles`'
    )) {
      rolesByName.set(r.name.trim().toLowerCase(), r.id)
    }
    for (const p of await query<Array<{ id: string; key: string }>>(
      'SELECT `id`, `key` FROM `permissions`'
    )) {
      permissionsByKey.set(p.key, p.id)
    }
    // Dry-run approximation (spec D6): no connection exists, so reference data is taken
    // from the pure seed constants — exactly what `pnpm db:seed` guarantees on staging.
    if (ctx.dryRun) {
      for (const r of SEED_ROLES) rolesByName.set(r.name.toLowerCase(), r.id)
      for (const p of SEED_PERMISSIONS) permissionsByKey.set(p.key, p.id)
    }
    const existingLinks = new Set(
      (
        await query<Array<{ role_id: string; permission_id: string }>>(
          'SELECT `role_id`, `permission_id` FROM `role_permissions`'
        )
      ).map((l) => `${l.role_id}|${l.permission_id}`)
    )
    const roleMap = mapFor(ctx, table)
    for (const r of source.roles) {
      if (roleMap[r.id]) {
        summary.skipped += 1
        continue
      }
      const name = trimToNull(r.name, 100)
      if (name === null) {
        addError(ctx, table, r.id, 'custom role without a name')
        continue
      }
      const existing = rolesByName.get(name.toLowerCase())
      if (existing) {
        roleMap[r.id] = existing
        summary.skipped += 1
        continue
      }
      const id = randomUUID()
      await exec(
        'INSERT INTO `roles` (`id`, `name`, `description`, `is_system`) VALUES (?, ?, ?, 0)',
        [id, name, trimToNull(r.description, 255)]
      )
      roleMap[r.id] = id
      rolesByName.set(name.toLowerCase(), id)
      summary.migrated += 1

      // role_permissions links (AUDITED — INSERT IGNORE keeps idempotent re-runs trigger-silent,
      // same rule as scripts/seed.ts). Existing pairs are pre-loaded so the report counts
      // skipped links honestly instead of hiding IGNORE hits.
      if (Array.isArray(r.permissionKeys)) {
        for (const permKey of r.permissionKeys) {
          const pk = trimToNull(permKey, 100)
          if (pk === null) continue
          const permId = permissionsByKey.get(pk)
          if (!permId) {
            addWarning(ctx, table, r.id, 'permissionKeys', pk, 'skipped_unknown_permission')
            continue
          }
          linksSummary.total += 1
          const pair = `${id}|${permId}`
          if (existingLinks.has(pair)) {
            linksSummary.skipped += 1
            continue
          }
          await exec(
            'INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`) VALUES (?, ?)',
            [id, permId]
          )
          existingLinks.add(pair)
          linksSummary.migrated += 1
        }
      }
    }
  })
  return { countries: { byCode: new Map(), byName: new Map() }, rolesByName }
}

interface PendingUserRow {
  id: string
  firebaseId: string
  email_verified: string | null
  first_activity_date: string | null
  created_by_raw: unknown
  followed_by_raw: unknown
  contacted_by_raw: unknown
  deleted_at: string | null
  deleted_by_raw: unknown
  updated_at: string
  media: string[]
  social: Array<{ platform: string; handle: string | null }>
}

async function migrateUsers(ctx: Ctx, source: FirebaseExport, lookups: Lookups) {
  const table = 'users'
  const summary = summaryFor(ctx, table)
  summary.total = source.users.length

  const rows: PendingUserRow[] = []

  await inTx(ctx, async (exec, query) => {
    const countryByCode = lookups.countries.byCode
    const countryByName = lookups.countries.byName
    for (const c of await query<Array<{ id: string; code: string; name: string }>>(
      'SELECT `id`, `code`, `name` FROM `settings_countries`'
    )) {
      if (!countryByCode.has(c.code.toUpperCase())) countryByCode.set(c.code.toUpperCase(), c.id)
      if (!countryByName.has(c.name.trim().toLowerCase())) {
        countryByName.set(c.name.trim().toLowerCase(), c.id)
      }
    }
    const countryMap = mapFor(ctx, 'settings_countries')
    for (const c of source.settingsCountries) {
      const id = countryMap[c.id]
      if (!id) continue
      const name = trimToNull(c.name, 150)?.toLowerCase()
      const code = normalizeCountryCode(c.code)
      if (name && !countryByName.has(name)) countryByName.set(name, id)
      if (code && !countryByCode.has(code)) countryByCode.set(code, id)
    }

    const rolesByName = lookups.rolesByName
    const readRoleId = rolesByName.get('read') ?? null

    const emailSeen = new Map<string, string>() // lower email -> uuid
    for (const e of await query<Array<{ id: string; email: string }>>(
      'SELECT `id`, `email` FROM `users`'
    )) {
      emailSeen.set(e.email.toLowerCase(), e.id)
    }
    const userMap = mapFor(ctx, table)
    const assigned = new Set(Object.values(userMap)) // uuids this migration owns (any run)

    for (const u of source.users) {
      if (userMap[u.id]) {
        summary.skipped += 1
        continue
      }
      const email = normalizeEmail(u.email)
      if (email === null) {
        addError(ctx, table, u.id, `invalid email: ${JSON.stringify(u.email ?? null)}`)
        continue
      }
      const collision = emailSeen.get(email)
      if (collision !== undefined) {
        if (assigned.has(collision)) {
          addError(ctx, table, u.id, 'duplicate email')
          continue
        }
        // Pre-existing DB row with this email (natural-key idempotency after partial runs):
        // link the firebase id to it and do NOT insert.
        userMap[u.id] = collision
        assigned.add(collision)
        summary.skipped += 1
        continue
      }
      const fullName = capitalizeName(u.name)
      if (fullName === null) {
        addError(ctx, table, u.id, 'missing full name (full_name is NOT NULL)')
        continue
      }

      const gender = normalizeGender(u.gender)
      const groupAge = normalizeGroupAge(u.groupAge)
      const contactType = normalizeContactType(u.contactType)
      const status = normalizeUserStatus(u.status)

      let roleId: string | null = null
      const roleRaw = trimToNull(u.role)
      if (roleRaw !== null) roleId = rolesByName.get(roleRaw.toLowerCase()) ?? null
      if (roleId === null) {
        roleId = readRoleId
        if (roleRaw !== null && readRoleId !== null) {
          addWarning(ctx, table, u.id, 'role', roleRaw, 'defaulted_to_read')
        }
      }
      if (roleId === null) {
        addError(ctx, table, u.id, 'no role resolvable (seed roles missing — run pnpm db:seed)')
        continue
      }

      let countryId: string | null = null
      const countryRaw = trimToNull(u.country)
      if (countryRaw !== null) {
        const code = normalizeCountryCode(countryRaw)
        countryId =
          (code ? countryByCode.get(code) : undefined) ??
          countryByName.get(countryRaw.toLowerCase()) ??
          countryMap[countryRaw] ??
          null
        if (countryId === null) addWarning(ctx, table, u.id, 'country', countryRaw, 'set_to_null')
      }

      const id = randomUUID()
      const createdAt = tsColumnRequired(ctx, table, id, 'createdAt', u.createdAt)
      const updatedAt = tsColumnRequired(ctx, table, id, 'updatedAt', u.updatedAt ?? u.createdAt)
      const media = normalizeMediaList(u.mediaContacted)
      const social = normalizeSocialEntries(u.social, u.socialInfo)
      const row: PendingUserRow = {
        id,
        firebaseId: u.id,
        email_verified: tsColumn(ctx, table, id, 'emailVerified', u.emailVerified),
        first_activity_date: tsColumn(ctx, table, id, 'firstActivityDate', u.firstActivityDate),
        created_by_raw: u.createdBy,
        followed_by_raw: u.followedBy,
        contacted_by_raw: u.contactedBy,
        deleted_at: tsColumn(ctx, table, id, 'deletedAt', u.deletedAt),
        deleted_by_raw: u.deletedBy,
        updated_at: updatedAt,
        media,
        social,
      }

      if (gender.fallback) addWarning(ctx, table, id, 'gender', gender.original, 'set_to_null')
      if (groupAge.fallback)
        addWarning(ctx, table, id, 'group_age', groupAge.original, 'set_to_null')
      if (contactType.fallback)
        addWarning(ctx, table, id, 'contact_type', contactType.original, 'set_to_null')
      if (status.fallback) addWarning(ctx, table, id, 'status', status.original, 'set_to_inactive')

      await exec(
        `INSERT INTO \`users\`
         (\`id\`, \`full_name\`, \`email\`, \`email_verified\`, \`image\`, \`country_id\`,
          \`local_hour\`, \`media_contacted\`, \`first_activity_date\`, \`gender\`, \`group_age\`,
          \`occupation\`, \`contact_type\`, \`role_id\`, \`status\`, \`created_at\`, \`updated_at\`,
          \`deleted_at\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          fullName,
          email,
          row.email_verified,
          normalizeImageUrl(u.photoURL),
          countryId,
          trimToNull(u.localHour, 100),
          media.length > 0 ? JSON.stringify(media) : null,
          row.first_activity_date,
          gender.value,
          groupAge.value,
          trimToNull(u.occupation, 255),
          contactType.value,
          roleId,
          status.value ?? 'active',
          createdAt,
          updatedAt,
          row.deleted_at,
        ]
      )
      userMap[u.id] = id
      assigned.add(id)
      emailSeen.set(email, id)
      rows.push(row)
      summary.migrated += 1
    }

    // ---- pass 2: resolve self-references now that every uuid exists ----
    for (const row of rows) {
      const set: string[] = []
      const params: unknown[] = []
      const followedBy = resolveUserRef(ctx, table, row.id, 'followed_by_id', row.followed_by_raw)
      if (followedBy) {
        set.push('`followed_by_id` = ?')
        params.push(followedBy)
      }
      const contactedBy = resolveUserRef(
        ctx,
        table,
        row.id,
        'contacted_by_id',
        row.contacted_by_raw
      )
      if (contactedBy) {
        set.push('`contacted_by_id` = ?')
        params.push(contactedBy)
      }
      const createdBy = resolveUserRef(ctx, table, row.id, 'created_by_id', row.created_by_raw)
      if (createdBy) {
        set.push('`created_by_id` = ?')
        params.push(createdBy)
      }
      const deletedBy = resolveUserRef(ctx, table, row.id, 'deleted_by_id', row.deleted_by_raw)
      if (deletedBy) {
        set.push('`deleted_by_id` = ?')
        params.push(deletedBy)
      }
      if (set.length > 0) {
        // updated_at is ON UPDATE CURRENT_TIMESTAMP — re-pin the legacy value (mapping:
        // updatedAt is the ORIGINAL timestamp, not the migration instant).
        set.push('`updated_at` = ?')
        params.push(row.updated_at, row.id)
        await exec(`UPDATE \`users\` SET ${set.join(', ')} WHERE \`id\` = ?`, params)
      }
    }
  })

  await migrateUserChildTables(ctx, rows)
}

async function migrateUserChildTables(ctx: Ctx, rows: PendingUserRow[]) {
  const mediaSummary = summaryFor(ctx, 'user_media')
  const socialSummary = summaryFor(ctx, 'user_social')
  mediaSummary.total = rows.reduce((n, r) => n + r.media.length, 0)
  socialSummary.total = rows.reduce((n, r) => n + r.social.length, 0)

  await inTx(ctx, async (exec, query) => {
    const existingMedia = new Set(
      (
        await query<Array<{ user_id: string; media_type: string }>>(
          'SELECT `user_id`, `media_type` FROM `user_media`'
        )
      ).map((r) => `${r.user_id}|${r.media_type}`)
    )
    const existingSocial = new Set(
      (
        await query<Array<{ user_id: string; platform: string }>>(
          'SELECT `user_id`, `platform` FROM `user_social`'
        )
      ).map((r) => `${r.user_id}|${r.platform}`)
    )
    for (const row of rows) {
      for (const mediaType of row.media) {
        const key = `${row.id}|${mediaType}`
        if (existingMedia.has(key)) {
          mediaSummary.skipped += 1
          continue
        }
        await exec('INSERT INTO `user_media` (`id`, `user_id`, `media_type`) VALUES (?, ?, ?)', [
          randomUUID(),
          row.id,
          mediaType,
        ])
        existingMedia.add(key)
        mediaSummary.migrated += 1
      }
      for (const social of row.social) {
        const key = `${row.id}|${social.platform}`
        if (existingSocial.has(key)) {
          socialSummary.skipped += 1
          continue
        }
        await exec(
          'INSERT INTO `user_social` (`id`, `user_id`, `platform`, `handle`) VALUES (?, ?, ?, ?)',
          [randomUUID(), row.id, social.platform, social.handle]
        )
        existingSocial.add(key)
        socialSummary.migrated += 1
      }
    }
  })
}

interface MigratedActivityRow {
  id: string
  activity_date: string
  created_by_raw: unknown
  deleted_by_raw: unknown
  updated_at: string
}

async function migrateActivities(ctx: Ctx, source: FirebaseExport) {
  const typesSummary = summaryFor(ctx, 'activity_types')
  const summary = summaryFor(ctx, 'activities')

  const typeNames = new Map<string, string>() // lower name -> raw name
  for (const a of source.activities) {
    const name = trimToNull(a.activityType, 150)
    if (name !== null && !typeNames.has(name.toLowerCase())) typeNames.set(name.toLowerCase(), name)
  }
  typesSummary.total = typeNames.size
  summary.total = source.activities.length

  const activityRows: MigratedActivityRow[] = []

  await inTx(ctx, async (exec, query) => {
    const typeMap = mapFor(ctx, 'activity_types')
    const existingTypes = new Map<string, string>()
    for (const t of await query<Array<{ id: string; name: string }>>(
      'SELECT `id`, `name` FROM `activity_types`'
    )) {
      existingTypes.set(t.name.trim().toLowerCase(), t.id)
    }
    if (ctx.dryRun) {
      // same seed-constant approximation as migrateRoles (spec D6)
      for (const t of SEED_ACTIVITY_TYPES) existingTypes.set(t.name.toLowerCase(), t.id)
    }
    for (const [lower, rawName] of typeNames) {
      if (typeMap[lower]) {
        typesSummary.skipped += 1
        continue
      }
      const existing = existingTypes.get(lower)
      if (existing) {
        typeMap[lower] = existing
        typesSummary.skipped += 1
        continue
      }
      const id = randomUUID()
      await exec(
        'INSERT INTO `activity_types` (`id`, `name`, `is_active`, `created_by_id`) VALUES (?, ?, 1, NULL)',
        [id, rawName]
      )
      typeMap[lower] = id
      existingTypes.set(lower, id)
      typesSummary.migrated += 1
      addWarning(ctx, 'activity_types', id, 'name', rawName, 'created_from_export')
    }

    const activityMap = mapFor(ctx, 'activities')
    for (const a of source.activities) {
      if (activityMap[a.id]) {
        summary.skipped += 1
        continue
      }
      const lower = (trimToNull(a.activityType, 150) ?? '').toLowerCase()
      const typeId = typeMap[lower]
      if (!typeId) {
        addError(
          ctx,
          'activities',
          a.id,
          `unresolvable activity type: ${JSON.stringify(a.activityType)}`
        )
        continue
      }
      const id = randomUUID()
      const title = trimToNull(a.title, 255)
      const typeName = typeNames.get(lower) ?? lower
      if (title === null) {
        addWarning(ctx, 'activities', id, 'title', a.title ?? null, 'defaulted_to_type_name')
      }
      const created = tsColumnRequired(ctx, 'activities', id, 'createdAt', a.createdAt)
      const updated = tsColumnRequired(
        ctx,
        'activities',
        id,
        'updatedAt',
        a.updatedAt ?? a.createdAt
      )
      const activityDate = tsColumnRequired(ctx, 'activities', id, 'activityDate', a.activityDate)
      const notes = trimToNull(a.notes)
      const deletedAt = tsColumn(ctx, 'activities', id, 'deletedAt', a.deletedAt)
      await exec(
        `INSERT INTO \`activities\`
         (\`id\`, \`activity_type_id\`, \`activity_date\`, \`title\`, \`notes\`,
          \`created_at\`, \`updated_at\`, \`deleted_at\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          typeId,
          activityDate,
          title ?? typeName.slice(0, 255),
          notes,
          created,
          updated,
          deletedAt,
        ]
      )
      activityMap[a.id] = id
      activityRows.push({
        id,
        activity_date: activityDate,
        created_by_raw: a.createdBy,
        deleted_by_raw: a.deletedBy,
        updated_at: updated,
      })
      summary.migrated += 1
    }

    // pass 2: created_by / deleted_by self-references (they point at users).
    for (const row of activityRows) {
      const set: string[] = []
      const params: unknown[] = []
      const createdBy = resolveUserRef(
        ctx,
        'activities',
        row.id,
        'created_by_id',
        row.created_by_raw
      )
      if (createdBy) {
        set.push('`created_by_id` = ?')
        params.push(createdBy)
      }
      const deletedBy = resolveUserRef(
        ctx,
        'activities',
        row.id,
        'deleted_by_id',
        row.deleted_by_raw
      )
      if (deletedBy) {
        set.push('`deleted_by_id` = ?')
        params.push(deletedBy)
      }
      if (set.length > 0) {
        set.push('`updated_at` = ?')
        params.push(row.updated_at, row.id)
        await exec(`UPDATE \`activities\` SET ${set.join(', ')} WHERE \`id\` = ?`, params)
      }
    }
  })

  await migrateActivityParticipants(ctx, source, activityRows)
}

async function migrateActivityParticipants(
  ctx: Ctx,
  source: FirebaseExport,
  activityRows: MigratedActivityRow[]
) {
  const summary = summaryFor(ctx, 'activity_participants')
  const byActivity = new Map(activityRows.map((r) => [r.id, r]))
  const embeddedActivityIds = new Set<string>() // activities using the embedded array

  interface Candidate {
    activityFirebaseId: string
    userFirebaseId: string
    attendedAt: unknown
    notes: unknown
    addedBy: unknown
  }
  const candidates: Candidate[] = []
  for (const a of source.activities) {
    if (!Array.isArray(a.participants) || a.participants.length === 0) continue
    embeddedActivityIds.add(a.id)
    for (const p of a.participants) {
      const uid =
        typeof p === 'string'
          ? p
          : typeof p === 'object' && p !== null
            ? String((p as { userId?: unknown }).userId ?? '')
            : ''
      if (uid) {
        candidates.push({
          activityFirebaseId: a.id,
          userFirebaseId: uid,
          attendedAt: null,
          notes: null,
          addedBy: null,
        })
      }
    }
  }
  for (const p of source.activityParticipants) {
    const aid = trimToNull(p.activityId)
    const uid = trimToNull(p.userId)
    if (!aid || !uid) {
      addError(ctx, 'activity_participants', p.id, 'participant without activityId/userId')
      continue
    }
    if (embeddedActivityIds.has(aid)) continue // embedded array wins for that activity
    candidates.push({
      activityFirebaseId: aid,
      userFirebaseId: uid,
      attendedAt: p.attendedAt,
      notes: p.notes,
      addedBy: p.addedBy,
    })
  }
  summary.total = candidates.length

  await inTx(ctx, async (exec, query) => {
    const existing = new Set(
      (
        await query<Array<{ activity_id: string; user_id: string }>>(
          'SELECT `activity_id`, `user_id` FROM `activity_participants`'
        )
      ).map((r) => `${r.activity_id}|${r.user_id}`)
    )
    const activityMap = mapFor(ctx, 'activities')
    for (const cand of candidates) {
      const activityId = activityMap[cand.activityFirebaseId]
      if (!activityId) {
        addOrphan(ctx, 'activity_participants', '-', 'activity_id', cand.activityFirebaseId)
        continue
      }
      const userId = mapFor(ctx, 'users')[cand.userFirebaseId]
      if (!userId) {
        addOrphan(ctx, 'activity_participants', activityId, 'user_id', cand.userFirebaseId)
        continue
      }
      const pair = `${activityId}|${userId}`
      if (existing.has(pair)) {
        // mapping: (activity_id, user_id) unique — keep first, log warning.
        addWarning(
          ctx,
          'activity_participants',
          activityId,
          'user_id',
          cand.userFirebaseId,
          'duplicate_kept_first'
        )
        summary.skipped += 1
        continue
      }
      const row = byActivity.get(activityId)
      const attended =
        tsColumn(ctx, 'activity_participants', activityId, 'attendedAt', cand.attendedAt) ??
        row?.activity_date ??
        ctx.runNow
      const addedBy = resolveUserRef(
        ctx,
        'activity_participants',
        activityId,
        'added_by_id',
        cand.addedBy
      )
      await exec(
        'INSERT INTO `activity_participants` (`id`, `activity_id`, `user_id`, `attended_at`, `notes`, `added_by_id`) VALUES (?, ?, ?, ?, ?, ?)',
        [randomUUID(), activityId, userId, attended, trimToNull(cand.notes), addedBy]
      )
      existing.add(pair)
      summary.migrated += 1
    }
  })
}

async function migrateReceptionEntries(ctx: Ctx, source: FirebaseExport) {
  const table = 'reception_entries'
  const summary = summaryFor(ctx, table)
  summary.total = source.receptionEntries.length
  const map = mapFor(ctx, table)

  await inTx(ctx, async (exec) => {
    for (const r of source.receptionEntries) {
      if (map[r.id]) {
        summary.skipped += 1
        continue
      }
      const entryDate = tsColumn(ctx, table, r.id, 'entryDate', r.entryDate)
      if (entryDate === null) {
        addError(ctx, table, r.id, 'missing or invalid entryDate (entry_date is NOT NULL)')
        continue
      }
      const id = randomUUID()
      const userId = resolveUserRef(ctx, table, id, 'user_id', r.user)
      const createdBy = resolveUserRef(ctx, table, id, 'created_by_id', r.createdBy)
      await exec(
        `INSERT INTO \`reception_entries\`
         (\`id\`, \`entry_date\`, \`user_id\`, \`visitor_name\`, \`purpose\`, \`notes\`, \`created_by_id\`, \`created_at\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          entryDate,
          userId,
          trimToNull(r.visitorName, 255),
          trimToNull(r.purpose, 255),
          trimToNull(r.notes),
          createdBy,
          tsColumnRequired(ctx, table, id, 'createdAt', r.createdAt),
        ]
      )
      map[r.id] = id
      summary.migrated += 1
    }
  })
}

async function migratePendingRegistrations(ctx: Ctx, source: FirebaseExport, lookups: Lookups) {
  const table = 'pending_registrations'
  const summary = summaryFor(ctx, table)
  summary.total = source.pendingRegistrations.length
  const map = mapFor(ctx, table)

  await inTx(ctx, async (exec, query) => {
    const countryByCode = lookups.countries.byCode
    const countryByName = lookups.countries.byName
    for (const c of await query<Array<{ id: string; code: string; name: string }>>(
      'SELECT `id`, `code`, `name` FROM `settings_countries`'
    )) {
      if (!countryByCode.has(c.code.toUpperCase())) countryByCode.set(c.code.toUpperCase(), c.id)
      if (!countryByName.has(c.name.trim().toLowerCase())) {
        countryByName.set(c.name.trim().toLowerCase(), c.id)
      }
    }

    for (const p of source.pendingRegistrations) {
      if (map[p.id]) {
        summary.skipped += 1
        continue
      }
      const fullName = capitalizeName(p.fullName)
      if (fullName === null) {
        addError(ctx, table, p.id, 'missing full name (full_name is NOT NULL)')
        continue
      }
      const email = normalizeEmail(p.email)
      if (email === null) {
        addError(ctx, table, p.id, `invalid email: ${JSON.stringify(p.email ?? null)}`)
        continue
      }
      const id = randomUUID()

      const gender = normalizeGender(p.gender)
      const groupAge = normalizeGroupAge(p.groupAge)
      const contactType = normalizeContactType(p.contactType)
      const status = normalizePendingStatus(p.status)
      if (gender.fallback) addWarning(ctx, table, id, 'gender', gender.original, 'set_to_null')
      if (groupAge.fallback)
        addWarning(ctx, table, id, 'group_age', groupAge.original, 'set_to_null')
      if (contactType.fallback)
        addWarning(ctx, table, id, 'contact_type', contactType.original, 'set_to_null')
      if (status.fallback) addWarning(ctx, table, id, 'status', status.original, 'set_to_pending')

      let countryId: string | null = null
      const countryRaw = trimToNull(p.country)
      if (countryRaw !== null) {
        const code = normalizeCountryCode(countryRaw)
        countryId =
          (code ? countryByCode.get(code) : undefined) ??
          countryByName.get(countryRaw.toLowerCase()) ??
          mapFor(ctx, 'settings_countries')[countryRaw] ??
          null
        if (countryId === null) addWarning(ctx, table, id, 'country', countryRaw, 'set_to_null')
      }
      let roleId: string | null = null
      const roleRaw = trimToNull(p.role)
      if (roleRaw !== null) {
        roleId = lookups.rolesByName.get(roleRaw.toLowerCase()) ?? null
        if (roleId === null) addWarning(ctx, table, id, 'role', roleRaw, 'set_to_null')
      }

      let ip: string | null = null
      const ipRaw = trimToNull(p.ipAddress, 45)
      if (ipRaw !== null) {
        if (isValidIp(ipRaw)) ip = ipRaw
        else addWarning(ctx, table, id, 'ipAddress', ipRaw, 'set_to_null')
      }

      const media = normalizeMediaList(p.mediaContacted)
      await exec(
        `INSERT INTO \`pending_registrations\`
         (\`id\`, \`full_name\`, \`email\`, \`followed_by_id\`, \`country_id\`, \`local_hour\`,
          \`media_contacted\`, \`first_activity_date\`, \`contacted_by_id\`, \`gender\`, \`group_age\`,
          \`occupation\`, \`contact_type\`, \`role_id\`, \`status\`, \`submitted_at\`, \`ip_address\`,
          \`user_agent\`, \`reviewed_by_id\`, \`reviewed_at\`, \`review_notes\`, \`promoted_to_user_id\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          fullName,
          email,
          resolveUserRef(ctx, table, id, 'followed_by_id', p.followedBy),
          countryId,
          trimToNull(p.localHour, 100),
          media.length > 0 ? JSON.stringify(media) : null,
          tsColumn(ctx, table, id, 'firstActivityDate', p.firstActivityDate),
          resolveUserRef(ctx, table, id, 'contacted_by_id', p.contactedBy),
          gender.value,
          groupAge.value,
          trimToNull(p.occupation, 255),
          contactType.value,
          roleId,
          status.value ?? 'pending',
          tsColumnRequired(ctx, table, id, 'submittedAt', p.submittedAt),
          ip,
          trimToNull(p.userAgent),
          resolveUserRef(ctx, table, id, 'reviewed_by_id', p.reviewedBy),
          tsColumn(ctx, table, id, 'reviewedAt', p.reviewedAt),
          trimToNull(p.reviewNotes),
          resolveUserRef(ctx, table, id, 'promoted_to_user_id', p.promotedToUser),
        ]
      )
      map[p.id] = id
      summary.migrated += 1
    }
  })
}

async function migrateSettingsGeneric(ctx: Ctx, source: FirebaseExport) {
  const table = 'settings_generic'
  const summary = summaryFor(ctx, table)
  summary.total = source.settingsGeneric.length
  const map = mapFor(ctx, table)

  await inTx(ctx, async (exec, query) => {
    const existing = new Set<string>()
    for (const row of await query<Array<{ id: string }>>('SELECT `id` FROM `settings_generic`')) {
      existing.add(row.id)
    }
    for (const g of source.settingsGeneric) {
      const normalized = normalizeGenericSetting({
        id: g.id,
        key: g.key,
        value: g.value,
        type: g.type,
      })
      if (normalized === null) {
        addError(ctx, table, g.id, 'generic setting without key')
        continue
      }
      const mapped = map[g.id]
      if (mapped) {
        summary.skipped += 1
        continue
      }
      if (existing.has(normalized.id)) {
        // natural-key (id) reuse — idempotency across re-runs / overlap with runtime rows.
        map[g.id] = normalized.id
        summary.skipped += 1
        continue
      }
      if (normalized.inferred) {
        addWarning(ctx, table, normalized.id, 'type', g.type ?? null, `inferred_${normalized.type}`)
      }
      await exec(
        'INSERT INTO `settings_generic` (`id`, `value`, `type`, `description`, `updated_by_id`) VALUES (?, ?, ?, ?, ?)',
        [
          normalized.id,
          JSON.stringify(normalized.value),
          normalized.type,
          trimToNull(g.description, 255),
          resolveUserRef(ctx, table, normalized.id, 'updated_by_id', g.updatedBy),
        ]
      )
      map[g.id] = normalized.id
      existing.add(normalized.id)
      const ts = tsColumn(ctx, table, normalized.id, 'updatedAt', g.updatedAt)
      if (ts !== null) {
        await exec('UPDATE `settings_generic` SET `updated_at` = ? WHERE `id` = ?', [
          ts,
          normalized.id,
        ])
      }
      summary.migrated += 1
    }
  })
}

// ---------------------------------------------------------------------------
// orchestrator
// ---------------------------------------------------------------------------

export interface RunOptions {
  source: FirebaseExport
  pool: Pool | null // null forces dry-run semantics
  dryRun: boolean
  maps: MigrationIdMaps
  sourceDir: string
  log?: (message: string) => void
}

export async function runLegacyMigration(options: RunOptions): Promise<MigrationReport> {
  const startedAt = Date.now()
  const report = emptyReport(options.dryRun ? 'dry-run' : 'execute', options.sourceDir)
  const ctx: Ctx = {
    pool: options.dryRun ? null : options.pool,
    dryRun: options.dryRun,
    maps: options.maps,
    report,
    runNow: isoToMysql(new Date().toISOString()),
    log: options.log ?? ((message) => logger.info(message)),
  }
  for (const t of [
    'users',
    'settings_countries',
    'roles',
    'activity_types',
    'activities',
    'user_media',
    'user_social',
    'activity_participants',
    'reception_entries',
    'pending_registrations',
    'settings_generic',
  ]) {
    mapFor(ctx, t)
  }

  for (const message of options.source.sourceErrors) {
    const idx = message.indexOf(': ')
    const table = idx > 0 ? message.slice(0, idx) : 'source'
    const detail = idx > 0 ? message.slice(idx + 2) : message
    addError(ctx, table, '-', detail)
  }
  for (const file of options.source.missingFiles) {
    ctx.log(`[migrate] optional file missing (treated as empty): ${file}`)
  }

  ctx.log('[migrate] 1/10 settings_countries')
  const countries = await migrateSettingsCountries(ctx, options.source)
  ctx.log('[migrate] 2/10 roles + role_permissions')
  const lookups = await migrateRoles(ctx, options.source)
  lookups.countries = countries
  ctx.log('[migrate] 3/10 users (2 passes)')
  await migrateUsers(ctx, options.source, lookups)
  ctx.log('[migrate] 4/10 activity_types + activities (2 passes)')
  await migrateActivities(ctx, options.source)
  ctx.log('[migrate] 5/10 activity_participants')
  // (participants are migrated inside migrateActivities — needs activity_date defaults)
  ctx.log('[migrate] 6/10 reception_entries')
  await migrateReceptionEntries(ctx, options.source)
  ctx.log('[migrate] 7/10 pending_registrations')
  await migratePendingRegistrations(ctx, options.source, lookups)
  ctx.log('[migrate] 8/10 settings_generic')
  await migrateSettingsGeneric(ctx, options.source)
  ctx.log('[migrate] 9/10 user_media + user_social — done inside users step')
  ctx.log('[migrate] 10/10 audit trail — trigger-written with user_agent marker')

  report.finished_at = new Date().toISOString()
  report.duration_ms = Date.now() - startedAt
  return report
}
