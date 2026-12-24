/**
 * The pool escapes Date params in UTC (client.ts `timezone: 'Z'`), so the date-range
 * comparisons are symmetric with the trigger-written CURRENT_TIMESTAMP(3) rows.
 */
import { and, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm'
import { auditLogs, users } from '@/server/db/schema'
import type { PaginatedResponse, PaginationParams } from '@/types/api'
import type { AuditLog, AuditLogFilters } from '@/types/audit-log'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

type AuditRow = typeof auditLogs.$inferSelect

function toLog(row: AuditRow): AuditLog {
  return { ...row }
}

function parseDateFilter(value: string | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** base64url(`${epochMillis}:${uuid}`) — occurred_at DESC, id DESC page order. */
function encodeCursor(row: AuditLog): string {
  const raw = `${row.occurred_at.getTime()}:${row.id}`
  return Buffer.from(raw, 'utf-8').toString('base64url')
}

function decodeCursor(cursor: string | null): { date: Date; id: string } | null {
  if (!cursor) return null
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf-8')
    const match = decoded.match(
      /^(\d+):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/
    )
    if (!match) return null
    const date = new Date(Number(match[1]))
    if (!Number.isFinite(date.getTime())) return null
    return { date, id: match[2] }
  } catch {
    return null
  }
}

function filterConditions(filters: AuditLogFilters, cursor: { date: Date; id: string } | null) {
  const conditions: SQL[] = []
  // Filter strings are schema-validated against the enum before reaching this call;
  // the cast only satisfies Drizzle's column typing.
  if (filters.action) conditions.push(eq(auditLogs.action, filters.action as AuditRow['action']))
  if (filters.user_id) conditions.push(eq(auditLogs.user_id, filters.user_id))
  if (filters.entity_type) conditions.push(eq(auditLogs.entity_type, filters.entity_type))
  const from = parseDateFilter(filters.date_from)
  if (from) conditions.push(gte(auditLogs.occurred_at, from))
  const to = parseDateFilter(filters.date_to)
  if (to) conditions.push(lte(auditLogs.occurred_at, to))
  if (cursor) {
    // Keyset: strictly older than the cursor row, or same instant but older id.
    conditions.push(
      sql`(${auditLogs.occurred_at} < ${cursor.date} OR (${auditLogs.occurred_at} = ${cursor.date} AND ${auditLogs.id} < ${cursor.id}))`
    )
  }
  return conditions
}

class AuditLogRepository extends BaseRepository {
  async findLogPage(
    filters: AuditLogFilters = {},
    pagination: PaginationParams = {},
    tx?: DatabaseTransaction
  ): Promise<PaginatedResponse<AuditLog>> {
    const limit = Math.min(Math.max(1, Math.trunc(pagination.limit ?? 20)), 100)
    const rawCursor = pagination.cursor ?? null
    const cursor = decodeCursor(rawCursor)
    const conditions = filterConditions(filters, cursor)

    const rows = await this.client(tx)
      .select()
      .from(auditLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(auditLogs.occurred_at), desc(auditLogs.id))
      .limit(limit + 1)

    const hasNextPage = rows.length > limit
    const data = (hasNextPage ? rows.slice(0, limit) : rows).map(toLog)
    return {
      data,
      nextCursor: hasNextPage ? encodeCursor(data[data.length - 1]!) : null,
      previousCursor: cursor ? rawCursor : null,
      hasNextPage,
      hasPreviousPage: cursor !== null,
    }
  }

  async findById(id: string, tx?: DatabaseTransaction): Promise<AuditLog | null> {
    const rows = await this.client(tx).select().from(auditLogs).where(eq(auditLogs.id, id)).limit(1)
    return rows[0] ? toLog(rows[0]) : null
  }

  async listEntityTypes(tx?: DatabaseTransaction): Promise<string[]> {
    const rows = await this.client(tx)
      .select({ entity_type: auditLogs.entity_type })
      .from(auditLogs)
      .groupBy(auditLogs.entity_type)
      .orderBy(auditLogs.entity_type)
    return rows.map((r) => r.entity_type)
  }

  /** Distinct actors (user_id) that still resolve to a users row — the "user" filter
   *  Select. Soft-deleted users are INCLUDED (audit history must stay attributable);
   *  hard-deleted ids (FK SET NULL) have no name to show and are skipped. */
  async listActors(tx?: DatabaseTransaction): Promise<Array<{ id: string; full_name: string }>> {
    const rows = await this.client(tx)
      .select({ id: users.id, full_name: users.full_name })
      .from(auditLogs)
      .innerJoin(users, eq(users.id, auditLogs.user_id))
      .where(sql`${auditLogs.user_id} IS NOT NULL`)
      .groupBy(users.id, users.full_name)
      .orderBy(users.full_name)
    return rows
  }
}

export const auditLogRepository = new AuditLogRepository()
