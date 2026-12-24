/**
 * Read-only aggregate counters for the admin dashboard. Every method is a single
 * parameterized COUNT/MAX probe (Drizzle query builder — never string-concatenated SQL).
 * Soft-deleted rows are excluded everywhere the module lists exclude them.
 */
import { and, count, eq, gte, isNull, lt, max, sql } from 'drizzle-orm'
import {
  activities,
  activityParticipants,
  activityTypes,
  auditLogs,
  pendingRegistrations,
  receptionEntries,
  users,
} from '@/server/db/schema'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

export interface UserCounts {
  total: number
  active: number
  inactive: number
  suspended: number
  new_this_month: number
}

export interface ActivityCounts {
  total: number
  this_month: number
  participants_this_month: number
}

export interface ReceptionCounts {
  total: number
  this_month: number
}

export interface PendingCounts {
  total: number
  oldest_submitted_at: Date | null
}

export interface AuditCounts {
  total: number
  last_24h: number
  latest_at: Date | null
}

export interface RecentActivity {
  id: string
  title: string
  type_name: string | null
  activity_date: Date
}

function num(value: unknown): number {
  return Number(value ?? 0)
}

class DashboardRepository extends BaseRepository {
  /** One grouped scan for the status breakdown + two indexed COUNT probes. */
  async userCounts(monthStart: Date, tx?: DatabaseTransaction): Promise<UserCounts> {
    const c = this.client(tx)
    const alive = isNull(users.deleted_at)
    const [byStatus, totalRow, newRows] = await Promise.all([
      c.select({ status: users.status, n: count() }).from(users).where(alive).groupBy(users.status),
      c.select({ n: count() }).from(users).where(alive),
      c
        .select({ n: count() })
        .from(users)
        .where(and(alive, gte(users.created_at, monthStart))),
    ])
    const statusMap = new Map(byStatus.map((r) => [r.status, num(r.n)]))
    return {
      total: num(totalRow[0]?.n),
      active: statusMap.get('active') ?? 0,
      inactive: statusMap.get('inactive') ?? 0,
      suspended: statusMap.get('suspended') ?? 0,
      new_this_month: num(newRows[0]?.n),
    }
  }

  async pendingCounts(tx?: DatabaseTransaction): Promise<PendingCounts> {
    const c = this.client(tx)
    const pending = eq(pendingRegistrations.status, 'pending')
    const [totalRows, oldestRows] = await Promise.all([
      c.select({ n: count() }).from(pendingRegistrations).where(pending),
      c
        .select({ oldest: max(pendingRegistrations.submitted_at) })
        .from(pendingRegistrations)
        .where(pending),
    ])
    return {
      total: num(totalRows[0]?.n),
      oldest_submitted_at: oldestRows[0]?.oldest ?? null,
    }
  }

  async activityCounts(
    monthStart: Date,
    monthEndExclusive: Date,
    tx?: DatabaseTransaction
  ): Promise<ActivityCounts> {
    const c = this.client(tx)
    const alive = isNull(activities.deleted_at)
    const inMonth = and(
      alive,
      gte(activities.activity_date, monthStart),
      lt(activities.activity_date, monthEndExclusive)
    )
    const [totalRows, monthRows, participantRows] = await Promise.all([
      c.select({ n: count() }).from(activities).where(alive),
      c.select({ n: count() }).from(activities).where(inMonth),
      c
        .select({ n: count() })
        .from(activityParticipants)
        .innerJoin(activities, eq(activityParticipants.activity_id, activities.id))
        .where(inMonth),
    ])
    return {
      total: num(totalRows[0]?.n),
      this_month: num(monthRows[0]?.n),
      participants_this_month: num(participantRows[0]?.n),
    }
  }

  async receptionCounts(
    monthStart: Date,
    monthEndExclusive: Date,
    tx?: DatabaseTransaction
  ): Promise<ReceptionCounts> {
    const c = this.client(tx)
    const [totalRows, monthRows] = await Promise.all([
      c.select({ n: count() }).from(receptionEntries),
      c
        .select({ n: count() })
        .from(receptionEntries)
        .where(
          and(
            gte(receptionEntries.entry_date, monthStart),
            lt(receptionEntries.entry_date, monthEndExclusive)
          )
        ),
    ])
    return { total: num(totalRows[0]?.n), this_month: num(monthRows[0]?.n) }
  }

  async auditCounts(since24h: Date, tx?: DatabaseTransaction): Promise<AuditCounts> {
    const c = this.client(tx)
    const [totalRows, recentRows, latestRows] = await Promise.all([
      c.select({ n: count() }).from(auditLogs),
      c.select({ n: count() }).from(auditLogs).where(gte(auditLogs.occurred_at, since24h)),
      c.select({ latest: max(auditLogs.occurred_at) }).from(auditLogs),
    ])
    return {
      total: num(totalRows[0]?.n),
      last_24h: num(recentRows[0]?.n),
      latest_at: latestRows[0]?.latest ?? null,
    }
  }

  /** Latest non-deleted activities for the "recent activity" strip (limit clamped). */
  async recentActivities(limit = 5, tx?: DatabaseTransaction): Promise<RecentActivity[]> {
    const clamped = Math.min(Math.max(Math.trunc(limit), 1), 20)
    const rows = await this.client(tx)
      .select({
        id: activities.id,
        title: activities.title,
        type_name: activityTypes.name,
        activity_date: activities.activity_date,
      })
      .from(activities)
      .leftJoin(activityTypes, eq(activities.activity_type_id, activityTypes.id))
      .where(isNull(activities.deleted_at))
      .orderBy(sql`${activities.activity_date} DESC`, sql`${activities.id} DESC`)
      .limit(clamped)
    return rows
  }

  /** Cheap connectivity probe + round-trip latency for the health card. */
  async ping(): Promise<{ ok: boolean; latencyMs: number | null }> {
    const started = performance.now()
    try {
      await this.client().execute(sql`SELECT 1`)
      return { ok: true, latencyMs: Math.round((performance.now() - started) * 10) / 10 }
    } catch {
      return { ok: false, latencyMs: null }
    }
  }
}

export const dashboardRepository = new DashboardRepository()
