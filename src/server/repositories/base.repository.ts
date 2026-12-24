/**
 * BaseRepository — the ONLY module under src/server/repositories/** allowed to import the
 * db singleton (ESLint-enforced). Audit session variables are per-connection, so
 * `SET @audit_*` and the audited mutation MUST share ONE pinned transaction; every
 * repository mutation goes through withAudit() (or a caller-owned tx) to guarantee that.
 *
 * mysql2 notes: no `.returning()` (writes re-select by PK); a chained `.where()` REPLACES
 * the previous one, so filters are collected into a single `and(...)` predicate.
 */
import { db, type DatabaseTransaction } from '@/server/db/client'
import { setAuditContext, type AuditContext } from '@/server/services/audit.service'
import type { PaginationParams } from '@/types/api'
import { resolvePagination } from '@/lib/pagination'

/** Drizzle transaction object or the default db handle — what repository methods run on. */
export type QueryClient = typeof db | DatabaseTransaction

export type { DatabaseTransaction }

export abstract class BaseRepository {
  /** Client for a single statement: the in-flight tx when inside withAudit(), else db. */
  protected client(tx?: DatabaseTransaction): QueryClient {
    return tx ?? db
  }

  /** Opens ONE transaction, pins the audit session variables FIRST, then runs the writes. */
  protected async withAudit<T>(
    ctx: AuditContext,
    work: (tx: DatabaseTransaction) => Promise<T>
  ): Promise<T> {
    return db.transaction(async (tx) => {
      await setAuditContext(tx, ctx)
      return work(tx)
    })
  }

  /** Normalized pagination input for cursor queries (limit clamp 1..100, default 20). */
  protected pagination(params: PaginationParams = {}): { limit: number; cursor: string | null } {
    return resolvePagination(params)
  }
}
