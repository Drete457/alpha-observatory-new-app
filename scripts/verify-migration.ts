/**
 * Re-reads the export + the persisted id-map state produced by migrate-legacy.ts and runs
 * the shared validateMigration() checks. Exits non-zero on any FAIL so it can gate the
 * cutover in CI/runbooks.
 *
 * Usage: pnpm db:migrate:verify  [--source DIR] [--state FILE] [--report FILE] [--sample N]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import { loadFirebaseExport } from '../src/server/migration/loader'
import { validateMigration, validationOk } from '../src/server/migration/validate'
import {
  emptyReport,
  type MigrationIdMaps,
  type MigrationReport,
  type MigrationState,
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

function parseArgs(argv: string[]) {
  const out = {
    sourceDir: path.join('data', 'firebase-export'),
    statePath: path.join('data', 'migration-state.json'),
    reportPath: path.join('data', 'migration_report.json'),
    sample: 10,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--source') out.sourceDir = argv[++i] ?? out.sourceDir
    else if (arg === '--state') out.statePath = argv[++i] ?? out.statePath
    else if (arg === '--report') out.reportPath = argv[++i] ?? out.reportPath
    else if (arg === '--sample') out.sample = Number(argv[++i]) || 10
    else {
      logger.error(`[verify-migration] unknown argument: ${arg}`)
      process.exit(1)
    }
  }
  return out
}

async function main(): Promise<void> {
  loadEnv()
  const opts = parseArgs(process.argv.slice(2))
  const url = process.env.MIGRATION_DATABASE_URL
  if (!url) {
    logger.error('[verify-migration] MIGRATION_DATABASE_URL is not set')
    process.exit(1)
  }
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    /* invalid url fails below */
  }
  if (!LOOPBACK_HOSTS.has(host)) {
    logger.error(`[verify-migration] refusing non-loopback host "${host}"`)
    process.exit(1)
  }
  if (!existsSync(opts.statePath)) {
    logger.error(
      `[verify-migration] state file not found: ${opts.statePath} (run migrate-legacy first)`
    )
    process.exit(1)
  }

  const source = loadFirebaseExport(opts.sourceDir, { requireUsers: false })
  const state = JSON.parse(readFileSync(opts.statePath, 'utf8')) as Partial<MigrationState>
  const maps: MigrationIdMaps = state.maps ?? {}
  // The previous report's orphans (if readable) give check #8 its subject; otherwise the
  // validation still proves NULL integrity for every mapped row.
  let report: MigrationReport = emptyReport('execute', opts.sourceDir)
  if (existsSync(opts.reportPath)) {
    try {
      const prev = JSON.parse(readFileSync(opts.reportPath, 'utf8')) as MigrationReport
      // Keep the migration report intact; this run only refreshes validation[].
      if (prev && typeof prev === 'object' && prev.summary) report = prev
    } catch {
      /* tolerate unreadable previous report */
    }
  }

  const pool = await mysql.createPool({
    uri: url,
    connectionLimit: 1,
    multipleStatements: false,
    timezone: 'Z',
  })
  try {
    report.validation = await validateMigration({
      pool,
      source,
      maps,
      report,
      sampleSize: opts.sample,
    })
    for (const c of report.validation) logger.info(`[verify:${c.status}] ${c.name}: ${c.detail}`)
    mkdirSync(path.dirname(opts.reportPath), { recursive: true })
    writeFileSync(
      opts.reportPath,
      JSON.stringify({ ...report, finished_at: new Date().toISOString() }, null, 2)
    )
    logger.info(
      `[verify-migration] ${validationOk(report.validation) ? 'ALL CHECKS OK' : 'FAILURES PRESENT'} — report updated: ${opts.reportPath}`
    )
    process.exit(validationOk(report.validation) ? 0 : 1)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  logger.error('[verify-migration] FATAL', error)
  process.exit(1)
})
