import { and, eq, gte, inArray, isNull, like, lte, sql, type SQL } from 'drizzle-orm'
import { activities, activityParticipants } from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { InvalidStateError } from '@/lib/errors'
import type { AuditContext } from '@/server/services/audit.service'
import type { PaginatedResponse, PaginationParams } from '@/types/api'
import type { Activity, ActivityFilters, CreateActivityInput } from '@/types/activity'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

export type ActivityUpdatePatch = {
  activity_type_id?: string
  activity_date?: string
  title?: string
  notes?: string | null
}

type ActivityRow = typeof activities.$inferSelect

function toActivity(row: ActivityRow): Activity {
  return { ...row }
}

function escapeLike(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

function parseDateFilter(value: string | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Drizzle/mysql2 error narrowing (errno survives the driver wrapper). */
function mysqlErrorCode(error: unknown): string | undefined {
  const candidate = error as { code?: string; cause?: { code?: string } }
  return candidate?.code ?? candidate?.cause?.code
}

/**
 * Unknown activity_type_id (fk_activities_type RESTRICT) → InvalidStateError.
 * activities has no unique business key, so ER_DUP_ENTRY cannot occur on writes.
 */
function mapWriteError(error: unknown): unknown {
  const code = mysqlErrorCode(error)
  if (code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW') {
    return new InvalidStateError('Referenced activity type or user id does not exist')
  }
  return error
}

/**
 * Date-ordered cursor: base64url(`${epochMillis}:${uuid}`) — the page sorts by
 * activity_date DESC, id DESC, so the cursor must carry BOTH components to stay stable
 * across equal dates (keyset pagination). Anything not matching that shape (e.g. a plain
 * id cursor from another module) degrades to "first page" — never a crash.
 */
function encodeDateCursor(row: Activity): string {
  const raw = `${row.activity_date.getTime()}:${row.id}`
  return Buffer.from(raw, 'utf-8').toString('base64url')
}

function decodeDateCursor(cursor: string | null): { date: Date; id: string } | null {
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

class ActivityRepository extends BaseRepository {
  async findById(id: string, tx?: DatabaseTransaction): Promise<Activity | null> {
    const rows = await this.client(tx)
      .select()
      .from(activities)
      .where(and(eq(activities.id, id), isNull(activities.deleted_at)))
      .limit(1)
    return rows[0] ? toActivity(rows[0]) : null
  }

  /** Explicit include-deleted variant (detail of a just-deleted row / admin forensics). */
  async findByIdWithDeleted(id: string, tx?: DatabaseTransaction): Promise<Activity | null> {
    const rows = await this.client(tx)
      .select()
      .from(activities)
      .where(eq(activities.id, id))
      .limit(1)
    return rows[0] ? toActivity(rows[0]) : null
  }

  async findActivityPage(
    filters: ActivityFilters = {},
    pagination: PaginationParams = {},
    tx?: DatabaseTransaction
  ): Promise<PaginatedResponse<Activity>> {
    // NOTE: deliberately NOT this.pagination() — its resolvePagination runs decodeCursor
    // (UUID-only) which would nullify the composite `${epochMillis}:${uuid}` cursor.
    // Limit clamp is kept; the raw opaque cursor goes straight to decodeDateCursor.
    const limit = Math.min(Math.max(1, Math.trunc(pagination.limit ?? 20)), 100)
    const rawCursor = pagination.cursor ?? null
    const cursor = decodeDateCursor(rawCursor)
    const conditions: SQL[] = [isNull(activities.deleted_at)]

    if (filters.activity_type_id) {
      conditions.push(eq(activities.activity_type_id, filters.activity_type_id))
    }
    const from = parseDateFilter(filters.date_from)
    if (from) conditions.push(gte(activities.activity_date, from))
    const to = parseDateFilter(filters.date_to)
    if (to) conditions.push(lte(activities.activity_date, to))
    if (filters.search) {
      conditions.push(like(activities.title, `%${escapeLike(filters.search)}%`))
    }
    if (cursor) {
      // Keyset: strictly older than the cursor row, or same date but older id.
      conditions.push(
        sql`(${activities.activity_date} < ${cursor.date} OR (${activities.activity_date} = ${cursor.date} AND ${activities.id} < ${cursor.id}))`
      )
    }

    const rows = await this.client(tx)
      .select()
      .from(activities)
      .where(and(...conditions))
      .orderBy(sql`${activities.activity_date} DESC`, sql`${activities.id} DESC`)
      .limit(limit + 1)

    const hasNextPage = rows.length > limit
    const data = (hasNextPage ? rows.slice(0, limit) : rows).map(toActivity)
    return {
      data,
      nextCursor: hasNextPage ? encodeDateCursor(data[data.length - 1]) : null,
      previousCursor: cursor ? rawCursor : null,
      hasNextPage,
      hasPreviousPage: cursor !== null,
    }
  }

  /** participants_count per page row — ONE grouped query, never N+1. */
  async countParticipantsFor(
    activityIds: string[],
    tx?: DatabaseTransaction
  ): Promise<Map<string, number>> {
    if (activityIds.length === 0) return new Map()
    const rows = await this.client(tx)
      .select({ activity_id: activityParticipants.activity_id, count: sql<number>`COUNT(*)` })
      .from(activityParticipants)
      .where(inArray(activityParticipants.activity_id, activityIds))
      .groupBy(activityParticipants.activity_id)
    return new Map(rows.map((r) => [r.activity_id, Number(r.count)]))
  }

  async create(
    data: CreateActivityInput,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<Activity> {
    const id = generateId()
    const run = async (t: DatabaseTransaction): Promise<Activity> => {
      try {
        await t.insert(activities).values({
          id,
          activity_type_id: data.activity_type_id,
          activity_date: new Date(data.activity_date),
          title: data.title,
          notes: data.notes ?? null,
          created_by_id: ctx.userId,
        })
      } catch (error) {
        throw mapWriteError(error)
      }
      const created = await t.select().from(activities).where(eq(activities.id, id)).limit(1)
      if (!created[0]) throw new Error(`activity insert succeeded but row ${id} not found`)
      return toActivity(created[0])
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  /** Audited partial update; `deleted_*`/`created_*` are not writable here. */
  async update(
    id: string,
    data: ActivityUpdatePatch,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<Activity | null> {
    const run = async (t: DatabaseTransaction): Promise<Activity | null> => {
      const set: Record<string, unknown> = {}
      if (data.activity_type_id !== undefined) set.activity_type_id = data.activity_type_id
      if (data.activity_date !== undefined) set.activity_date = new Date(data.activity_date)
      if (data.title !== undefined) set.title = data.title
      if (data.notes !== undefined) set.notes = data.notes
      // updated_at is maintained by the DB (ON UPDATE CURRENT_TIMESTAMP(3)) — do not set.

      if (Object.keys(set).length > 0) {
        try {
          await t
            .update(activities)
            .set(set)
            .where(and(eq(activities.id, id), isNull(activities.deleted_at)))
        } catch (error) {
          throw mapWriteError(error)
        }
      }
      const rows = await t
        .select()
        .from(activities)
        .where(and(eq(activities.id, id), isNull(activities.deleted_at)))
        .limit(1)
      return rows[0] ? toActivity(rows[0]) : null
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }

  async softDelete(
    id: string,
    deletedBy: string,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<boolean> {
    const run = async (t: DatabaseTransaction): Promise<boolean> => {
      const result = await t
        .update(activities)
        .set({ deleted_at: new Date(), deleted_by_id: deletedBy })
        .where(and(eq(activities.id, id), isNull(activities.deleted_at)))
      return affectedRows(result) === 1
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }
}

/** mysql2 result wrapper → affectedRows (Drizzle returns [ResultSetHeader, fields]). */
function affectedRows(result: unknown): number {
  const first = (result as [unknown])[0] as { affectedRows?: number } | undefined
  return first?.affectedRows ?? 0
}

export const activityRepository = new ActivityRepository()
