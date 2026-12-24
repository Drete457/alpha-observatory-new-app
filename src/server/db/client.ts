/**
 * Runtime database client. Reads ONLY `DATABASE_URL` (least-privilege `app_user`, DML —
 * no DDL); MIGRATION_DATABASE_URL is exclusively for drizzle-kit and the scripts.
 * `multipleStatements: false` blocks stacked-SQL injection into the audit-context SET;
 * `timezone: 'Z'` keeps Date read/write escaping symmetric (UTC wall time).
 * globalThis caching prevents pool leaks across dev hot reloads. Server-only module.
 */
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2'
import mysql from 'mysql2/promise'

export type DatabaseHandle = {
  db: MySql2Database
  pool: mysql.Pool
}

export type DatabaseTransaction = Parameters<Parameters<MySql2Database['transaction']>[0]>[0]

function assertRuntimeUrl(): string {
  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. The runtime client must use the least-privilege app_user connection; ' +
        'it intentionally does NOT fall back to MIGRATION_DATABASE_URL.'
    )
  }
  return url
}

function createHandle(databaseUrl: string): DatabaseHandle {
  const pool = mysql.createPool({
    uri: databaseUrl,
    connectionLimit: 10,
    multipleStatements: false, // defense in depth against stacked-SQL injection
    timezone: 'Z',
  })
  return { db: drizzle(pool), pool }
}

const globalForDb = globalThis as unknown as { __alphaObservatoryDb?: DatabaseHandle }

const handle = globalForDb.__alphaObservatoryDb ?? createHandle(assertRuntimeUrl())
if (process.env.NODE_ENV !== 'production') {
  globalForDb.__alphaObservatoryDb = handle
}

export const db = handle.db
export const pool = handle.pool
