/**
 * Safety mirrors the other DB scripts: refuses non-loopback hosts unless
 * BACKUP_ALLOW_REMOTE=1; a connectivity + table-count pre-flight runs on the host through
 * DATABASE_URL so a misconfigured env fails loudly before any file is written.
 */
import { spawnSync } from 'node:child_process'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { createConnection } from 'mysql2/promise'
import dotenv from 'dotenv'
import { logger } from '../src/lib/logger'

function loadEnv(): void {
  for (const file of ['.env.local', '.env']) {
    const p = path.resolve(process.cwd(), file)
    if (existsSync(p)) dotenv.config({ path: p })
  }
}

interface DbConfig {
  user: string
  password: string
  host: string
  port: number
  database: string
}

function parseDatabaseUrl(url: string): DbConfig {
  const u = new URL(url)
  if (!u.pathname || u.pathname === '/') {
    throw new Error('DATABASE_URL must include the database name (segment after the port)')
  }
  return {
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    host: u.hostname,
    port: Number(u.port || 3306),
    database: u.pathname.replace(/^\//, ''),
  }
}

function utcStamp(now = new Date()): string {
  return now.toISOString().slice(0, 16).replace(':', '')
}

async function main(): Promise<void> {
  loadEnv()
  const url = process.env.DATABASE_URL ?? process.env.MIGRATION_DATABASE_URL
  if (!url) throw new Error('DATABASE_URL (or MIGRATION_DATABASE_URL) is not set')
  const cfg = parseDatabaseUrl(url)

  if (
    process.env.BACKUP_ALLOW_REMOTE !== '1' &&
    !['127.0.0.1', 'localhost', '::1'].includes(cfg.host)
  ) {
    throw new Error(
      `refusing to back up non-loopback host "${cfg.host}" (set BACKUP_ALLOW_REMOTE=1 to override)`
    )
  }

  // --- pre-flight: the host can actually reach the database it is backing up ---
  const conn = await createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    connectTimeout: 10_000,
  })
  try {
    const [rows] = await conn.query(
      'SELECT COUNT(*) AS tables_count FROM information_schema.tables WHERE table_schema = ?',
      [cfg.database]
    )
    const tableCount = Number((rows as Array<{ tables_count: number }>)[0]?.tables_count ?? 0)
    if (tableCount === 0)
      throw new Error(`database "${cfg.database}" has no tables — nothing to back up`)

    // --- dump ---
    const outDir = path.resolve(process.cwd(), process.env.BACKUP_DIR ?? 'backups')
    mkdirSync(outDir, { recursive: true })
    const outFile = path.join(outDir, `${cfg.database}-${utcStamp()}.sql.gz`)

    // Shell-injection hardening: the default path uses an argv
    // array — no shell, no interpolation. The DB name is validated even so.
    if (!/^[A-Za-z0-9_]+$/.test(cfg.database)) {
      throw new Error(`unsafe database name "${cfg.database}" — expected [A-Za-z0-9_]+`)
    }
    const overrideCmd = process.env.BACKUP_DUMP_CMD // TRUSTED operator command; runs via shell
    const child = overrideCmd
      ? spawnSync(overrideCmd, {
          shell: true,
          encoding: 'buffer',
          maxBuffer: 512 * 1024 * 1024,
        })
      : spawnSync(
          'docker',
          [
            'compose',
            'exec',
            '-T',
            'db',
            'mariadb-dump',
            '--single-transaction',
            '--routines',
            '--triggers',
            '--events',
            '--hex-blob',
            cfg.database,
          ],
          { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 }
        )
    const dumpCmd = overrideCmd ?? 'docker compose exec -T db mariadb-dump … ' + cfg.database
    if (child.error) throw new Error(`dump command failed to start: ${child.error.message}`)
    if (child.status !== 0 || !child.stdout || child.stdout.length === 0) {
      const stderr = child.stderr?.toString('utf-8') ?? ''
      throw new Error(
        `dump failed (exit ${child.status}): ${stderr.slice(0, 400) || 'empty stdout, no stderr'}\ncommand: ${dumpCmd}`
      )
    }

    await pipeline(Readable.from(child.stdout), createGzip(), createWriteStream(outFile))
    const size = statSync(outFile).size
    if (size < 100)
      throw new Error(`dump suspiciously small (${size} bytes) — aborting before prune`)
    logger.info(
      `[backup] wrote ${path.relative(process.cwd(), outFile)} (${(size / 1024).toFixed(1)} KiB, ${tableCount} tables)`
    )

    // --- retention (only after a verified successful dump) ---
    const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS ?? 30)
    if (!Number.isFinite(retentionDays) || retentionDays < 1) {
      throw new Error(`BACKUP_RETENTION_DAYS invalid: ${process.env.BACKUP_RETENTION_DAYS}`)
    }
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
    let pruned = 0
    for (const f of readdirSync(outDir)) {
      if (!f.endsWith('.sql.gz')) continue
      const full = path.join(outDir, f)
      if (statSync(full).mtimeMs < cutoff) {
        unlinkSync(full)
        pruned++
      }
    }
    logger.info(`[backup] retention ${retentionDays}d — pruned ${pruned} old file(s)`)
  } finally {
    await conn.end()
  }
}

main().catch((error) => {
  logger.error('[backup] FAILED:', error instanceof Error ? error.message : error)
  process.exit(1)
})
