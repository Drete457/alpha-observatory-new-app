/**
 * Safety:
 *  - root credentials only, loopback host only (identical rule to bootstrap-db.ts);
 *  - --destroy drops the staging database (guarded: refuses names not ending in the suffix);
 *  - dry-run prints the SQL without connecting.
 *
 * Usage:
 *   pnpm db:staging:up
 *   pnpm db:staging:down
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import mysql, { type RowDataPacket } from 'mysql2/promise'
import { escape, escapeId } from 'mysql2'
import dotenv from 'dotenv'
import { logger } from '../src/lib/logger'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
const STAGING_SUFFIX = '_migration'

function loadEnv(): void {
  const root = process.cwd()
  for (const file of ['.env.local', '.env']) {
    const fullPath = path.join(root, file)
    if (existsSync(fullPath)) dotenv.config({ path: fullPath })
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    logger.error(`[staging-db] missing env var ${name}`)
    process.exit(1)
  }
  return value
}

async function main(): Promise<void> {
  loadEnv()
  const argv = process.argv.slice(2)
  const destroy = argv.includes('--destroy')
  const dryRun = argv.includes('--dry-run')

  const dbName = requireEnv('DB_NAME')
  const stagingName = process.env.MIGRATION_STAGING_DB ?? `${dbName}${STAGING_SUFFIX}`
  if (!stagingName.endsWith(STAGING_SUFFIX)) {
    logger.error(
      `[staging-db] refusing to manage "${stagingName}" — name must end with ${STAGING_SUFFIX}`
    )
    process.exit(1)
  }
  const host = process.env.DB_HOST ?? '127.0.0.1'
  if (!LOOPBACK_HOSTS.has(host)) {
    logger.error(`[staging-db] refusing non-loopback host "${host}"`)
    process.exit(1)
  }
  const port = Number(process.env.DB_PORT ?? '3306')
  const appUser = requireEnv('DB_USER')
  const migrationUser = requireEnv('DB_MIGRATION_USER')

  const staging = escapeId(stagingName)
  const source = escapeId(dbName)
  const dropStmts = [`DROP DATABASE IF EXISTS ${staging};`]
  const createStmts = [
    `CREATE DATABASE ${staging} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
  ]
  // app_migrations needs full DDL+TRIGGER on the sandbox (it also hosts trigger DEFINERs);
  // app_user keeps the SAME least-privilege shape bootstrap-db establishes (per-table DML,
  // audit_logs INSERT+SELECT, db-level TRIGGER) so the staging DB is a faithful rehearsal.
  const grantStmts = [
    `GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, CREATE TEMPORARY TABLES, LOCK TABLES, EXECUTE, TRIGGER, SHOW VIEW ON ${staging}.* TO ${escape(migrationUser)}@'%';`,
    `GRANT TRIGGER ON ${staging}.* TO ${escape(appUser)}@'%';`,
    'FLUSH PRIVILEGES;',
  ]
  const perTableGrantStmts = (tables: string[]): string[] =>
    tables
      .filter((t) => t !== '__drizzle_migrations')
      .flatMap((t) =>
        t === 'audit_logs'
          ? [`GRANT INSERT, SELECT ON ${staging}.${escapeId(t)} TO ${escape(appUser)}@'%';`]
          : [
              `GRANT SELECT, INSERT, UPDATE, DELETE ON ${staging}.${escapeId(t)} TO ${escape(appUser)}@'%';`,
            ]
      )

  if (dryRun) {
    logger.info('=== staging-db DRY RUN ===')
    for (const s of [...dropStmts, ...createStmts]) logger.info(s)
    logger.info(`-- + SHOW CREATE TABLE clone of every table in ${dbName} (triggers included)`)
    logger.info(
      `-- + per-table grants to ${appUser} mirroring bootstrap-db (audit_logs INSERT+SELECT only)`
    )
    for (const s of grantStmts) logger.info(s)
    if (destroy) logger.info(`-- --destroy: ${dropStmts[0]}`)
    return
  }

  const conn = await mysql.createConnection({
    host,
    port,
    user: 'root',
    password: requireEnv('DB_ROOT_PASSWORD'),
    multipleStatements: false,
  })
  try {
    if (destroy) {
      await conn.query(`DROP DATABASE IF EXISTS ${staging}`)
      logger.info(`[staging-db] dropped ${stagingName}`)
      return
    }
    // Always rebuild from scratch: staging must mirror the CURRENT frozen schema exactly.
    await conn.query(`DROP DATABASE IF EXISTS ${staging}`)
    await conn.query(`CREATE DATABASE ${staging} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    // clone DDL references unqualified names (FKs, triggers) — the session must be IN the sandbox
    await conn.query(`USE ${staging}`)

    const [tables] = await conn.query<RowDataPacket[]>(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME <> '__drizzle_migrations' ORDER BY TABLE_NAME`,
      [dbName]
    )
    const tableNames = (tables as Array<{ TABLE_NAME: string }>).map((r) => r.TABLE_NAME)
    await conn.query('SET FOREIGN_KEY_CHECKS = 0')
    let cloned = 0
    let triggers = 0
    try {
      for (const tableName of tableNames) {
        const [res] = await conn.query<RowDataPacket[]>(
          `SHOW CREATE TABLE ${source}.${escapeId(tableName)}`
        )
        const ddl = (res[0] as { 'Create Table'?: string } | undefined)?.['Create Table']
        if (!ddl) continue
        await conn.query(ddl)
        cloned += 1
        const t = (ddl.match(/CREATE TRIGGER/g) ?? []).length
        triggers += t
      }
    } finally {
      await conn.query('SET FOREIGN_KEY_CHECKS = 1')
    }
    const [triggerRows] = await conn.query<RowDataPacket[]>(
      'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? ORDER BY TRIGGER_NAME',
      [dbName]
    )
    for (const t of triggerRows as Array<{ TRIGGER_NAME: string }>) {
      const [res] = await conn.query<RowDataPacket[]>(
        `SHOW CREATE TRIGGER ${source}.${escapeId(t.TRIGGER_NAME)}`
      )
      const stmt = (res[0] as { 'SQL Original Statement'?: string } | undefined)?.[
        'SQL Original Statement'
      ]
      if (!stmt) continue
      await conn.query(stmt)
      triggers += 1
    }
    for (const stmt of perTableGrantStmts(tableNames)) await conn.query(stmt)
    for (const stmt of grantStmts) await conn.query(stmt)
    logger.info(
      `[staging-db] ${stagingName} ready — ${cloned} tables + ${triggers} triggers cloned from ${dbName}; grants applied to ${appUser} + ${migrationUser}`
    )
  } finally {
    await conn.end()
  }
}

main().catch((error) => {
  logger.error('[staging-db] FATAL', error)
  process.exit(1)
})
