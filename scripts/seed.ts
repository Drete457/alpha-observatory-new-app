/**
 * Executes under MIGRATION_DATABASE_URL (`app_migrations`) per the env contract — never
 * DATABASE_URL. Data comes from src/server/rbac/seed.ts.
 *
 * Usage: pnpm db:seed
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import { drizzle } from 'drizzle-orm/mysql2'
import { sql } from 'drizzle-orm'
import mysql, { type RowDataPacket } from 'mysql2/promise'
import {
  SEED_ACTIVITY_TYPES,
  SEED_COUNTRIES,
  SEED_PERMISSIONS,
  SEED_ROLES,
  SEED_SOCIAL_NETWORKS,
  permissionIdByKey,
} from '../src/server/rbac/seed'
import {
  activityTypes,
  permissions,
  rolePermissions,
  roles,
  settingsCountries,
  settingsSocialNetworks,
} from '../src/server/db/schema'
import { logger } from '../src/lib/logger'

function loadEnv(): void {
  const root = process.cwd()
  for (const file of ['.env.local', '.env']) {
    const fullPath = path.join(root, file)
    if (existsSync(fullPath)) dotenv.config({ path: fullPath })
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set (seed runs as app_migrations, never app_user)`)
  return value
}

async function main(): Promise<void> {
  loadEnv()
  const url = requireEnv('MIGRATION_DATABASE_URL')
  const conn = await mysql.createConnection(url)
  const db = drizzle(conn)

  logger.info('[seed] connected as app_migrations — seeding in one transaction')

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SET @audit_user_id = NULL, @audit_ip = NULL, @audit_user_agent = 'migration'`
    )

    // roles (not audited) — upsert keeps descriptions in sync across runs.
    for (const r of SEED_ROLES) {
      await tx
        .insert(roles)
        .values({ id: r.id, name: r.name, description: r.description, is_system: true })
        .onDuplicateKeyUpdate({ set: { name: r.name, description: r.description } })
    }

    // permissions (not audited).
    for (const p of SEED_PERMISSIONS) {
      await tx
        .insert(permissions)
        .values({ id: p.id, key: p.key, description: p.description })
        .onDuplicateKeyUpdate({ set: { key: p.key, description: p.description } })
    }

    // role_permissions (AUDITED) — IGNORE only; composite PK makes re-runs trigger-silent.
    let linkCount = 0
    for (const role of SEED_ROLES) {
      for (const key of role.permissionKeys) {
        await tx
          .insert(rolePermissions)
          .ignore()
          .values({ role_id: role.id, permission_id: permissionIdByKey(key) })
        linkCount += 1
      }
    }

    // activity_types (AUDITED) — IGNORE only (same reason).
    for (const at of SEED_ACTIVITY_TYPES) {
      await tx.insert(activityTypes).ignore().values({
        id: at.id,
        name: at.name,
        description: at.description,
        is_active: true,
        created_by_id: null,
      })
    }

    // settings_countries (AUDITED) — IGNORE only: never overwrite admin edits, and
    // the unique code index makes re-runs silent. Starter set for testing.
    for (const c of SEED_COUNTRIES) {
      await tx.insert(settingsCountries).ignore().values({
        id: c.id,
        name: c.name,
        code: c.code,
        timezone: c.timezone,
        is_active: true,
      })
    }

    // settings_social_networks (AUDITED) — IGNORE only: never overwrite an admin's
    // activation toggle; the unique name index makes re-runs trigger-silent.
    for (const n of SEED_SOCIAL_NETWORKS) {
      await tx.insert(settingsSocialNetworks).ignore().values({
        id: n.id,
        name: n.name,
        is_active: true,
        created_by_id: null,
      })
    }

    logger.info(
      `[seed] roles=${SEED_ROLES.length} permissions=${SEED_PERMISSIONS.length} ` +
        `role_permissions=${linkCount} activity_types=${SEED_ACTIVITY_TYPES.length} ` +
        `countries=${SEED_COUNTRIES.length} social_networks=${SEED_SOCIAL_NETWORKS.length}`
    )
  })

  // Post-transaction verification (reads, same connection). Parameterized COUNT probes;
  // mysql2/promise resolves to [rows, fields] — the generic makes the tuple explicit.
  const count = async (label: string, query: string, params: unknown[]): Promise<number> => {
    const [rows] = await conn.query<RowDataPacket[]>(query, params)
    const n = Number(rows[0]?.n ?? -1)
    logger.info(`[seed]   ${label} = ${n}`)
    return n
  }
  const roleN = await count('roles', 'SELECT COUNT(*) AS n FROM roles WHERE id LIKE ?', [
    '10000000-%',
  ])
  const permN = await count(
    'permissions',
    'SELECT COUNT(*) AS n FROM permissions WHERE id LIKE ?',
    ['20000000-%']
  )
  const linkN = await count(
    'role_permissions',
    'SELECT COUNT(*) AS n FROM role_permissions WHERE role_id LIKE ?',
    ['10000000-%']
  )
  const typeN = await count(
    'activity_types',
    'SELECT COUNT(*) AS n FROM activity_types WHERE id LIKE ?',
    ['30000000-%']
  )
  const countryN = await count(
    'settings_countries (seed ids)',
    'SELECT COUNT(*) AS n FROM settings_countries WHERE id LIKE ?',
    ['40000000-%']
  )
  const socialN = await count(
    'settings_social_networks (seed ids)',
    'SELECT COUNT(*) AS n FROM settings_social_networks WHERE id LIKE ?',
    ['50000000-%']
  )
  const auditN = await count(
    "audit_logs rows with @audit_user_agent='migration'",
    'SELECT COUNT(*) AS n FROM audit_logs WHERE user_agent = ?',
    ['migration']
  )
  logger.info('[seed] verification done', { roleN, permN, linkN, typeN, countryN, socialN, auditN })

  const expectedLinks = SEED_ROLES.reduce((sum, r) => sum + r.permissionKeys.length, 0)
  const ok =
    roleN === SEED_ROLES.length &&
    permN === SEED_PERMISSIONS.length &&
    linkN === expectedLinks &&
    typeN === SEED_ACTIVITY_TYPES.length &&
    countryN === SEED_COUNTRIES.length &&
    socialN === SEED_SOCIAL_NETWORKS.length
  if (!ok) {
    logger.error('[seed] FAILED — counts do not match seed data')
    process.exitCode = 1
  } else {
    logger.info('[seed] OK')
  }

  await conn.end()
}

main().catch((error) => {
  logger.error('[seed] error:', error)
  process.exit(1)
})
