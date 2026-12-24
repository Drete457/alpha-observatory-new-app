/**
 * Skips gracefully when DATABASE_URL cannot be resolved, so `pnpm test` stays green in CI
 * environments without the MariaDB container. Against the local app_db container it proves:
 *  1. app_user can run DML selects through Drizzle;
 *  2. multipleStatements is disabled (audit-context stacked-SQL defense in depth);
 *  3. app_user cannot perform DDL (least privilege);
 *  4. the client module refuses to fall back to MIGRATION_DATABASE_URL.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import dotenv from 'dotenv'

function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const root = process.cwd()
  for (const file of ['.env', '.env.local']) {
    const fullPath = path.join(root, file)
    if (!existsSync(fullPath)) continue
    const parsed = dotenv.parse(readFileSync(fullPath))
    if (parsed.DATABASE_URL) return parsed.DATABASE_URL
  }
  return undefined
}

const databaseUrl = resolveDatabaseUrl()

describe.skipIf(!databaseUrl)('db client (live app_db)', () => {
  let handle: {
    db: { execute: (sql: string) => Promise<unknown> }
    pool: { end: () => Promise<void> }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl
    delete (globalThis as Record<string, unknown>).__alphaObservatoryDb
    const client = await import('@/server/db/client')
    // Raw pool is used here to observe mysql2-level behaviour (Drizzle would wrap errors).
    handle = {
      db: {
        execute: async (sql: string) => (await client.pool.query(sql))[0],
      },
      pool: client.pool,
    }
  })

  afterAll(async () => {
    await handle?.pool.end()
  })

  it('connects as app_user and runs a trivial select through the pool', async () => {
    const rows = (await handle.db.execute('SELECT 1 + 1 AS answer')) as Array<{ answer: number }>
    expect(Number(rows[0].answer)).toBe(2)
  })

  it('rejects stacked statements (multipleStatements: false)', async () => {
    await expect(handle.db.execute('SELECT 1; SELECT 2')).rejects.toThrow(/syntax|multiple/i)
  })

  it('rejects DDL as app_user (least privilege)', async () => {
    await expect(handle.db.execute('CREATE TABLE __step3_probe (id INT)')).rejects.toThrow(
      /command denied|denied to user/i
    )
  })
})

describe.skipIf(!databaseUrl)('db client configuration contract', () => {
  it('does not fall back to MIGRATION_DATABASE_URL when DATABASE_URL is absent', async () => {
    const saved = process.env.DATABASE_URL
    const savedMigration = process.env.MIGRATION_DATABASE_URL
    delete (globalThis as Record<string, unknown>).__alphaObservatoryDb
    try {
      delete process.env.DATABASE_URL
      process.env.MIGRATION_DATABASE_URL = 'mysql://app_migrations:x@127.0.0.1:3306/app_database'
      vi.resetModules()
      await expect(import('@/server/db/client')).rejects.toThrow(/DATABASE_URL is not set/)
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved
      if (savedMigration !== undefined) process.env.MIGRATION_DATABASE_URL = savedMigration
      delete (globalThis as Record<string, unknown>).__alphaObservatoryDb
    }
  })
})
