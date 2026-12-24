#!/usr/bin/env node
/**
 * Pre-migration guard for setup:fresh.
 *
 * drizzle-kit runs the whole migration chain inside ONE transaction, but MariaDB
 * auto-commits DDL: a previously failed `pnpm db:migrate` (e.g. the audit triggers
 * referencing columns added by later migrations, before the triggers moved to the
 * last migration) leaves the created tables on disk with NO row in
 * __drizzle_migrations. The next run then dies on "Table ... already exists" at the
 * very first statement — a real error drizzle-kit hides behind its spinner.
 *
 * Exit codes:
 *   0 — clean (no residue) or fully applied: safe to migrate
 *   1 — residue WITH rows, or unreachable DB: manual recovery required
 *   2 — EMPTY residue (0 rows): a dev-database remnant — setup:fresh may offer to
 *       wipe it automatically (docker compose down -v / SETUP_FRESH_WIPE=1)
 * Usage: node scripts/check-db-state.mjs [mysql://...URL]
 * (defaults to MIGRATION_DATABASE_URL from .env)
 */
import 'dotenv/config'
import mysql from 'mysql2/promise'

const url = process.argv[2] ?? process.env.MIGRATION_DATABASE_URL
if (!url) {
  console.error('[check-db-state] no database URL (pass one or set MIGRATION_DATABASE_URL)')
  process.exit(1)
}

let conn = null
try {
  conn = await mysql.createConnection(url)
  const [[{ tables }]] = await conn.query(
    `SELECT COUNT(*) AS tables FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME <> '__drizzle_migrations'`
  )
  let applied = 0
  try {
    const [mrows] = await conn.query('SELECT COUNT(*) AS applied FROM `__drizzle_migrations`')
    applied = mrows[0].applied
  } catch {
    applied = 0
  }
  if (tables > 0 && applied === 0) {
    // Count real rows: a residue of a failed from-scratch migrate is provably empty
    // (the seed never ran) and setup:fresh can offer to wipe it automatically.
    let rows = 0
    try {
      const [tbls] = await conn.query(
        `SELECT TABLE_NAME AS t FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME <> '__drizzle_migrations'`
      )
      for (const { t } of tbls) {
        const [[c]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${t.replace(/`/g, '``')}\``)
        rows += Number(c.n)
      }
    } catch {
      rows = -1
    }
    // Distinguish the two ways to get here so the recovery hint is right.
    let staleCheckout = false
    try {
      const { readFileSync, readdirSync } = await import('node:fs')
      const dir = new URL('../src/server/db/migrations/', import.meta.url)
      for (const f of readdirSync(dir).filter((n) => /^0000_.*\.sql$/.test(n))) {
        if (readFileSync(new URL(f, dir), 'utf8').includes('-- ===== Audit triggers')) {
          staleCheckout = true
        }
      }
    } catch {
      /* not inspectable — keep the generic hint */
    }
    if (staleCheckout) {
      console.error(
        '\n[check-db-state] WARNING: this checkout is OUTDATED — its initial migration still\ncontains the audit triggers that reference columns added by later migrations (known\nto break a from-scratch migrate). Update the code (git pull) before re-running.'
      )
    }
    if (rows === 0) {
      console.error(
        [
          '',
          `[check-db-state] HALF-APPLIED EMPTY SCHEMA: ${tables} table(s) exist with 0 total`,
          'rows and __drizzle_migrations records no applied migration — the residue of an',
          'old failed `pnpm db:migrate` (MariaDB DDL auto-commits, so a rolled-back chain',
          'still leaves tables). The database contains no data; wiping it is safe.',
          'setup:fresh will offer to do it (non-interactive: SETUP_FRESH_WIPE=1).',
          '',
        ].join('\n')
      )
      await conn.end()
      process.exit(2)
    }
    console.error(
      [
        '',
        `[check-db-state] HALF-APPLIED SCHEMA: ${tables} table(s) exist but __drizzle_migrations records`,
        rows > 0
          ? `no applied migration — AND the residue contains ${rows} row(s).`
          : 'no applied migration.',
        'A re-run would die on "Table already exists". This needs a MANUAL decision;',
        'if this dev database is disposable, recover with:',
        '',
        '    docker compose down -v   # DESTRUCTIVE: drops the volume and ALL data',
        '    pnpm setup:fresh',
        '',
      ].join('\n')
    )
    await conn.end()
    process.exit(1)
  }
  console.log(`[check-db-state] OK — ${tables} table(s), ${applied} applied migration(s).`)
} catch (error) {
  console.error('[check-db-state] cannot inspect the database:', error.message)
  process.exitCode = 1
} finally {
  // Always release the socket: otherwise the open handle keeps the event loop
  // alive and setup:fresh would hang after the OK line.
  if (conn) await conn.end().catch(() => {})
}
