import { and, eq, gte, like, or, sql, type SQL } from 'drizzle-orm'
import { receptionEntries } from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { NotFoundError } from '@/lib/errors'
import type { AuditContext } from '@/server/services/audit.service'
import type { PaginatedResponse, PaginationParams } from '@/types/api'
import type { CreateReceptionEntryInput, ReceptionEntry, ReceptionFilters } from '@/types/reception'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

type ReceptionRow = typeof receptionEntries.$inferSelect

function toEntry(row: ReceptionRow): ReceptionEntry {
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

function encodeDateCursor(row: ReceptionEntry): string {
  const raw = `${row.entry_date.getTime()}:${row.id}`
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

class ReceptionRepository extends BaseRepository {
  async findById(id: string, tx?: DatabaseTransaction): Promise<ReceptionEntry | null> {
    const rows = await this.client(tx)
      .select()
      .from(receptionEntries)
      .where(eq(receptionEntries.id, id))
      .limit(1)
    return rows[0] ? toEntry(rows[0]) : null
  }

  async findEntryPage(
    filters: ReceptionFilters = {},
    pagination: PaginationParams = {},
    tx?: DatabaseTransaction
  ): Promise<PaginatedResponse<ReceptionEntry>> {
    const limit = Math.min(Math.max(1, Math.trunc(pagination.limit ?? 20)), 100)
    const rawCursor = pagination.cursor ?? null
    const cursor = decodeDateCursor(rawCursor)
    const conditions: SQL[] = []

    const from = parseDateFilter(filters.date_from)
    if (from) conditions.push(gte(receptionEntries.entry_date, from))
    const to = parseDateFilter(filters.date_to)
    if (to) conditions.push(sql`${receptionEntries.entry_date} <= ${to}`)
    if (filters.user_id) conditions.push(eq(receptionEntries.user_id, filters.user_id))
    if (filters.search) {
      const needle = `%${escapeLike(filters.search)}%`
      conditions.push(
        or(
          like(receptionEntries.visitor_name, needle),
          like(receptionEntries.purpose, needle),
          like(receptionEntries.notes, needle)
        )!
      )
    }
    if (cursor) {
      // Keyset: strictly older than the cursor row, or same instant but older id.
      conditions.push(
        sql`(${receptionEntries.entry_date} < ${cursor.date} OR (${receptionEntries.entry_date} = ${cursor.date} AND ${receptionEntries.id} < ${cursor.id}))`
      )
    }

    const rows = await this.client(tx)
      .select()
      .from(receptionEntries)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(sql`${receptionEntries.entry_date} DESC`, sql`${receptionEntries.id} DESC`)
      .limit(limit + 1)

    const hasNextPage = rows.length > limit
    const data = (hasNextPage ? rows.slice(0, limit) : rows).map(toEntry)
    return {
      data,
      nextCursor: hasNextPage ? encodeDateCursor(data[data.length - 1]!) : null,
      previousCursor: cursor ? rawCursor : null,
      hasNextPage,
      hasPreviousPage: cursor !== null,
    }
  }

  async create(
    data: CreateReceptionEntryInput,
    ctx: AuditContext,
    tx?: DatabaseTransaction
  ): Promise<ReceptionEntry> {
    const id = generateId()
    const run = async (t: DatabaseTransaction): Promise<ReceptionEntry> => {
      await t.insert(receptionEntries).values({
        id,
        entry_date: new Date(data.entry_date),
        user_id: data.user_id ?? null,
        visitor_name: data.visitor_name ?? null,
        purpose: data.purpose ?? null,
        notes: data.notes ?? null,
        created_by_id: ctx.userId,
      })
      const created = await t
        .select()
        .from(receptionEntries)
        .where(eq(receptionEntries.id, id))
        .limit(1)
      if (!created[0]) {
        throw new NotFoundError(`reception entry insert succeeded but row ${id} not found`)
      }
      return toEntry(created[0])
    }
    return tx ? run(tx) : this.withAudit(ctx, run)
  }
}

export const receptionRepository = new ReceptionRepository()
