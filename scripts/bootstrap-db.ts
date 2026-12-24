import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import mysql from 'mysql2/promise'
import { escape, escapeId } from 'mysql2'
import dotenv from 'dotenv'
import { logger } from '../src/lib/logger'

type Mode = 'dry-run' | 'execute'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

function loadEnv(): void {
  // .env is the base; .env.local overrides it; the real process environment wins last.
  const root = process.cwd()
  const original = { ...process.env }
  for (const file of ['.env', '.env.local']) {
    const fullPath = path.join(root, file)
    if (!existsSync(fullPath)) continue
    const parsed = dotenv.parse(readFileSync(fullPath))
    for (const [key, value] of Object.entries(parsed)) {
      process.env[key] = value
    }
  }
  for (const [key, value] of Object.entries(original)) {
    if (value !== undefined) process.env[key] = value
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value || value.trim() === '') {
    logger.error(`[bootstrap-db] missing required env var ${name} (set it in .env.local / .env)`)
    process.exit(1)
  }
  return value
}

function assertLoopback(host: string): void {
  if (!LOOPBACK_HOSTS.has(host)) {
    logger.error(
      `[bootstrap-db] refusing to run against non-loopback host "${host}" — the MariaDB instance must be bound to 127.0.0.1.`
    )
    process.exit(1)
  }
}

interface Config {
  mode: Mode
  host: string
  port: number
  dbName: string
  rootPassword: string
  appUser: string
  appPassword: string
  migrationUser: string
  migrationPassword: string
}

function parseConfig(): Config {
  loadEnv()
  const argv = process.argv.slice(2)
  const force = argv.includes('--force')
  const dryFlag = argv.includes('--dry-run')
  const isProduction = process.env.NODE_ENV === 'production'
  if (isProduction && !dryFlag && !force) {
    logger.error(
      '[bootstrap-db] NODE_ENV=production: refusing to execute grants. Pass --force to override (not recommended), or run with --dry-run.'
    )
    process.exit(1)
  }
  const mode: Mode = dryFlag ? 'dry-run' : 'execute'

  const dbName = requireEnv('DB_NAME')
  const host = process.env.DB_HOST ?? '127.0.0.1'
  assertLoopback(host)

  return {
    mode,
    host,
    port: Number(process.env.DB_PORT ?? '3306'),
    dbName,
    rootPassword: requireEnv('DB_ROOT_PASSWORD'),
    appUser: requireEnv('DB_USER'),
    appPassword: requireEnv('DB_PASSWORD'),
    migrationUser: requireEnv('DB_MIGRATION_USER'),
    migrationPassword: requireEnv('DB_MIGRATION_PASSWORD'),
  }
}

function userHost(name: string): string {
  return `${escape(name)}@'%'`
}

function phaseAStatements(cfg: Config): string[] {
  const app = userHost(cfg.appUser)
  const mig = userHost(cfg.migrationUser)
  const db = escapeId(cfg.dbName)
  return [
    `CREATE USER IF NOT EXISTS ${app} IDENTIFIED BY ${escape(cfg.appPassword)};`,
    `ALTER USER ${app} IDENTIFIED BY ${escape(cfg.appPassword)};`,
    `CREATE USER IF NOT EXISTS ${mig} IDENTIFIED BY ${escape(cfg.migrationPassword)};`,
    `ALTER USER ${mig} IDENTIFIED BY ${escape(cfg.migrationPassword)};`,
    `REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${app};`,
    `GRANT TRIGGER ON ${db}.* TO ${app};`,
    // Migration/admin account: full DDL + TRIGGER (implicit DEFINER = app_migrations; never dropped).
    `GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, CREATE TEMPORARY TABLES, LOCK TABLES, EXECUTE, TRIGGER, SHOW VIEW ON ${db}.* TO ${mig};`,
    'FLUSH PRIVILEGES;',
  ]
}

function phaseBStatements(cfg: Config, tables: string[], hasAuditLogs: boolean): string[] {
  const app = userHost(cfg.appUser)
  const db = escapeId(cfg.dbName)
  const stmts: string[] = []
  for (const table of tables) {
    stmts.push(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${db}.${escapeId(table)} TO ${app};`)
  }
  if (hasAuditLogs) {
    // audit_logs exception: INSERT (the 4 permitted manual actions) + SELECT only.
    // UPDATE/DELETE are never granted — immutability holds at the privilege layer AND via SIGNAL triggers.
    stmts.push(`GRANT INSERT, SELECT ON ${db}.${escapeId('audit_logs')} TO ${app};`)
  }
  stmts.push('FLUSH PRIVILEGES;')
  return stmts
}

function tableDiscoverySql(cfg: Config): string {
  return `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${escape(cfg.dbName)} AND TABLE_NAME <> 'audit_logs' ORDER BY TABLE_NAME`
}

interface CheckResult {
  name: string
  status: 'PASS' | 'FAIL' | 'SKIP'
  detail: string
}

async function verify(
  cfg: Config,
  conn: mysql.Connection,
  phaseBComplete: boolean
): Promise<CheckResult[]> {
  const results: CheckResult[] = []

  // 1. Both accounts exist.
  // Aliased because MariaDB renders the mysql.user view columns as capitalized `User`/`Host`.
  const [usersRows] = await conn.query(
    'SELECT `User` AS user, `Host` AS host FROM mysql.user WHERE `User` IN (?, ?)',
    [cfg.appUser, cfg.migrationUser]
  )
  const users = usersRows as Array<{ user: string; host: string }>
  const hasApp = users.some((u) => u.user === cfg.appUser)
  const hasMig = users.some((u) => u.user === cfg.migrationUser)
  results.push({
    name: 'accounts exist',
    status: hasApp && hasMig ? 'PASS' : 'FAIL',
    detail: `${cfg.appUser}=${hasApp ? 'yes' : 'NO'} ${cfg.migrationUser}=${hasMig ? 'yes' : 'NO'}`,
  })

  // 2. app_user database-level privileges: ONLY TRIGGER.
  // (MariaDB renders GRANTEE as "'app_user'@`%`" — LIKE-match instead of hardcoding quotes.)
  const [schemaRows] = await conn.query(
    'SELECT PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE LIKE ? AND TABLE_SCHEMA = ?',
    [`%${cfg.appUser}%`, cfg.dbName]
  )
  const schemaPrivs = (schemaRows as Array<{ PRIVILEGE_TYPE: string }>).map((r) => r.PRIVILEGE_TYPE)
  const unexpected = schemaPrivs.filter((p) => p !== 'TRIGGER')
  results.push({
    name: 'app_user db-level privileges == {TRIGGER}',
    status: schemaPrivs.includes('TRIGGER') && unexpected.length === 0 ? 'PASS' : 'FAIL',
    detail:
      `granted=[${schemaPrivs.join(', ') || 'none'}]` +
      (unexpected.length ? ` unexpected=[${unexpected.join(', ')}]` : ''),
  })

  // 3. app_user per-table grants (SKIP — not a failure — while the DB has no tables yet).
  if (phaseBComplete) {
    const [tableRows] = await conn.query(
      'SELECT TABLE_NAME, PRIVILEGE_TYPE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE LIKE ? AND TABLE_SCHEMA = ?',
      [`%${cfg.appUser}%`, cfg.dbName]
    )
    const byTable = new Map<string, Set<string>>()
    for (const row of tableRows as Array<{ TABLE_NAME: string; PRIVILEGE_TYPE: string }>) {
      if (!byTable.has(row.TABLE_NAME)) byTable.set(row.TABLE_NAME, new Set())
      byTable.get(row.TABLE_NAME)!.add(row.PRIVILEGE_TYPE)
    }
    const failures: string[] = []
    for (const [table, privs] of byTable) {
      const expected =
        table === 'audit_logs' ? ['INSERT', 'SELECT'] : ['DELETE', 'INSERT', 'SELECT', 'UPDATE']
      const actual = [...privs].sort()
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${table}: [${actual.join(', ')}]`)
      }
    }
    results.push({
      name: 'app_user per-table grants',
      status: failures.length === 0 ? 'PASS' : 'FAIL',
      detail: failures.length
        ? failures.join(' | ')
        : `${byTable.size} tables ok (audit_logs INSERT+SELECT only)`,
    })
  } else {
    results.push({
      name: 'app_user per-table grants',
      status: 'SKIP',
      detail: 'no tables yet — re-run pnpm db:bootstrap after pnpm db:migrate',
    })
  }

  // 4. app_user can actually connect (proves password + host match).
  try {
    const probe = await mysql.createConnection({
      host: cfg.host,
      port: cfg.port,
      user: cfg.appUser,
      password: cfg.appPassword,
      database: cfg.dbName,
    })
    await probe.end()
    results.push({
      name: 'app_user login test',
      status: 'PASS',
      detail: `connected to ${cfg.dbName}`,
    })
  } catch (error) {
    results.push({
      name: 'app_user login test',
      status: 'FAIL',
      detail: error instanceof Error ? error.message : String(error),
    })
  }

  return results
}

async function main(): Promise<void> {
  const cfg = parseConfig()
  const phaseA = phaseAStatements(cfg)

  if (cfg.mode === 'dry-run') {
    logger.info('=== bootstrap-db DRY RUN — no SQL executed, no connection opened ===\n')
    logger.info(
      '-- Phase A (users, REVOKE ALL granted by compose, db-level TRIGGER, app_migrations):'
    )
    for (const stmt of phaseA) logger.info(stmt)
    logger.info('\n-- Phase B (per-table DML, generated at execution time):')
    logger.info(`--   discovery: ${tableDiscoverySql(cfg)}`)
    logger.info(
      `--   per table: GRANT SELECT, INSERT, UPDATE, DELETE ON ${escapeId(cfg.dbName)}.<table> TO ${userHost(cfg.appUser)};`
    )
    logger.info(
      `--   exception: GRANT INSERT, SELECT ON ${escapeId(cfg.dbName)}.${escapeId('audit_logs')} TO ${userHost(cfg.appUser)};`
    )
    logger.info('--   then: FLUSH PRIVILEGES;')
    logger.info('\n(Phase B is skipped automatically while the database has no tables.)')
    return
  }

  logger.info(`[bootstrap-db] connecting as root to ${cfg.host}:${cfg.port} ...`)
  const conn = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: 'root',
    password: cfg.rootPassword,
    multipleStatements: false,
  })

  try {
    logger.info('\n== Phase A ==')
    for (const stmt of phaseA) {
      logger.info(`> ${stmt}`)
      await conn.query(stmt)
    }

    logger.info('\n== Phase B ==')
    const [rows] = await conn.query(tableDiscoverySql(cfg))
    const tables = (rows as Array<Record<string, string>>).map((r) => Object.values(r)[0])
    const [auditRows] = await conn.query(
      'SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? LIMIT 1',
      [cfg.dbName, 'audit_logs']
    )
    const hasAuditLogs = (auditRows as unknown[]).length > 0

    let phaseBComplete = false
    if (tables.length === 0 && !hasAuditLogs) {
      logger.info(
        '\n*** WARNING: table grants pending — the database has no tables yet (expected before the schema migration).'
      )
      logger.info('*** Re-run `pnpm db:bootstrap` immediately after the Step 4 schema migration.')
    } else {
      const stmts = phaseBStatements(cfg, tables, hasAuditLogs)
      for (const stmt of stmts) {
        logger.info(`> ${stmt}`)
        await conn.query(stmt)
      }
      phaseBComplete = hasAuditLogs
      if (!hasAuditLogs) {
        logger.info(
          '*** audit_logs does not exist yet — its INSERT/SELECT-only grant lands on the next re-run.'
        )
      }
    }

    logger.info('\n== Verification ==')
    const results = await verify(cfg, conn, phaseBComplete)
    const width = Math.max(...results.map((r) => r.name.length))
    for (const r of results) {
      logger.info(`  ${r.status.padEnd(4)}  ${r.name.padEnd(width)}  ${r.detail}`)
    }
    const failed = results.filter((r) => r.status === 'FAIL')
    if (failed.length > 0) {
      logger.error(`\n[bootstrap-db] FAILED: ${failed.length} verification check(s) did not pass.`)
      process.exitCode = 1
    } else {
      logger.info('\n[bootstrap-db] OK — all executed checks passed.')
    }
  } finally {
    await conn.end()
  }
}

main().catch((error) => {
  logger.error('[bootstrap-db] unexpected error:', error)
  process.exit(1)
})
