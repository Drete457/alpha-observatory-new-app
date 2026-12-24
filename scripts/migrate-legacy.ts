/**
 * Idempotency across runs relies on the firebase-id → uuid state file (default
 * data/migration-state.json) + natural keys — the frozen schema has no legacy_firebase_id
 * column (D1). Commit the state file alongside the report after a successful staging run.
 *
 * Safety rails (mirroring bootstrap-db.ts):
 *  - refuses non-loopback database hosts;
 *  - refuses execute mode on NODE_ENV=production without --force;
 *  - refuses execute against a database that already contains users WITHOUT a state file
 *    unless --force (protects a live DB from a blind second import);
 *  - --dry-run opens no connection at all.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import mysql, { type RowDataPacket } from 'mysql2/promise'
import dotenv from 'dotenv'
import { loadFirebaseExport } from '../src/server/migration/loader'
import { runLegacyMigration } from '../src/server/migration/engine'
import { validateMigration, validationOk } from '../src/server/migration/validate'
import type {
  MigrationIdMaps,
  MigrationReport,
  MigrationState,
} from '../src/server/migration/types'
import { logger } from '../src/lib/logger'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

function loadEnv(): void {
  const root = process.cwd()
  for (const file of ['.env.local', '.env']) {
    const fullPath = path.join(root, file)
    if (existsSync(fullPath)) dotenv.config({ path: fullPath })
  }
}

interface CliOptions {
  sourceDir: string
  reportPath: string
  statePath: string
  dryRun: boolean
  force: boolean
  skipValidation: boolean
  sample: number
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    sourceDir: path.join('data', 'firebase-export'),
    reportPath: path.join('data', 'migration_report.json'),
    statePath: path.join('data', 'migration-state.json'),
    dryRun: false,
    force: false,
    skipValidation: false,
    sample: 10,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => argv[++i]
    if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--force') opts.force = true
    else if (arg === '--skip-validation') opts.skipValidation = true
    else if (arg === '--source') opts.sourceDir = next() ?? opts.sourceDir
    else if (arg === '--report') opts.reportPath = next() ?? opts.reportPath
    else if (arg === '--state') opts.statePath = next() ?? opts.statePath
    else if (arg === '--sample') opts.sample = Number(next() ?? '10') || 10
    else {
      logger.error(`[migrate-legacy] unknown argument: ${arg}`)
      process.exit(1)
    }
  }
  return opts
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

function readState(statePath: string): MigrationIdMaps {
  if (!existsSync(statePath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<MigrationState>
    if (parsed.version === 1 && typeof parsed.maps === 'object' && parsed.maps !== null) {
      return parsed.maps
    }
  } catch {
    /* corrupt state: start fresh (natural-key dedup still protects against duplicates) */
  }
  return {}
}

function writeState(statePath: string, maps: MigrationIdMaps, sourceDir: string): void {
  const state: MigrationState = {
    version: 1,
    generated_at: new Date().toISOString(),
    source_dir: sourceDir,
    maps,
  }
  mkdirSync(path.dirname(statePath), { recursive: true })
  writeFileSync(statePath, JSON.stringify(state, null, 2))
}

function summarize(report: MigrationReport): void {
  for (const [table, s] of Object.entries(report.summary)) {
    logger.info(
      `[migrate] ${table}: total=${s.total} migrated=${s.migrated} skipped=${s.skipped} ` +
        `orphans=${s.orphans} warnings=${s.warnings} errors=${s.errors}`
    )
  }
}

async function main(): Promise<void> {
  loadEnv()
  const opts = parseArgs(process.argv.slice(2))
  const url = process.env.MIGRATION_DATABASE_URL
  if (!url) {
    logger.error('[migrate-legacy] MIGRATION_DATABASE_URL is not set (runs as app_migrations)')
    process.exit(1)
  }
  const host = hostOf(url)
  if (!LOOPBACK_HOSTS.has(host)) {
    logger.error(
      `[migrate-legacy] refusing to run against non-loopback host "${host}" — point MIGRATION_DATABASE_URL at the local/staging container.`
    )
    process.exit(1)
  }
  if (process.env.NODE_ENV === 'production' && !opts.dryRun && !opts.force) {
    logger.error(
      '[migrate-legacy] NODE_ENV=production: pass --force to execute (run --dry-run first, take a backup).'
    )
    process.exit(1)
  }

  logger.info(
    `[migrate-legacy] source=${opts.sourceDir} mode=${opts.dryRun ? 'dry-run' : 'execute'}`
  )
  const source = loadFirebaseExport(opts.sourceDir)
  if (source.sourceErrors.length > 0) {
    logger.warn(
      `[migrate-legacy] ${source.sourceErrors.length} source structure error(s) — they land in the report`
    )
  }

  if (opts.dryRun) {
    const report = await runLegacyMigration({
      source,
      pool: null,
      dryRun: true,
      maps: readState(opts.statePath),
      sourceDir: opts.sourceDir,
    })
    summarize(report)
    mkdirSync(path.dirname(opts.reportPath), { recursive: true })
    writeFileSync(
      opts.reportPath.replace(/\.json$/, '.dry-run.json'),
      JSON.stringify(report, null, 2)
    )
    logger.info(
      `[migrate-legacy] DRY RUN complete — ${report.errors.length} error(s); report: ${opts.reportPath.replace(/\.json$/, '.dry-run.json')} (no connection opened, no writes)`
    )
    process.exit(report.errors.length > 0 ? 1 : 0)
  }

  // Pool with connectionLimit 1: the engine pins one connection per transaction (audit
  // context contract) and validate.ts uses pool.getConnection() the same way.
  const conn = await mysql.createPool({
    uri: url,
    connectionLimit: 1,
    multipleStatements: false,
    timezone: 'Z',
  })
  try {
    const [guardRows] = await conn.query<RowDataPacket[]>(
      'SELECT (SELECT COUNT(*) FROM `users`) + (SELECT COUNT(*) FROM `activities`) AS n'
    )
    const existing = Number(guardRows[0]?.n ?? 0)
    if (existing > 0 && Object.keys(readState(opts.statePath)).length === 0 && !opts.force) {
      logger.error(
        `[migrate-legacy] target database already contains ${existing} users/activities rows and no state file was found at ${opts.statePath}. ` +
          'This looks like a live database — pass --force if the idempotent natural-key dedup is acceptable, or point MIGRATION_DATABASE_URL at staging.'
      )
      process.exit(1)
    }

    const maps = readState(opts.statePath)
    const report = await runLegacyMigration({
      source,
      pool: conn,
      dryRun: false,
      maps,
      sourceDir: opts.sourceDir,
    })

    if (!opts.skipValidation) {
      logger.info('[migrate-legacy] running post-migration validation (§Validação)')
      report.validation = await validateMigration({
        pool: conn,
        source,
        maps,
        report,
        sampleSize: opts.sample,
      })
      for (const c of report.validation) {
        logger.info(`[verify:${c.status}] ${c.name}: ${c.detail}`)
      }
    }

    summarize(report)
    mkdirSync(path.dirname(opts.reportPath), { recursive: true })
    writeFileSync(opts.reportPath, JSON.stringify(report, null, 2))
    writeState(opts.statePath, maps, opts.sourceDir)
    logger.info(
      `[migrate-legacy] finished — errors=${report.errors.length} validation_failed=${!validationOk(report.validation)} report=${opts.reportPath}`
    )
    process.exit(report.errors.length === 0 && validationOk(report.validation) ? 0 : 1)
  } finally {
    await conn.end()
  }
}

main().catch((error) => {
  logger.error('[migrate-legacy] FATAL', error)
  process.exit(1)
})
