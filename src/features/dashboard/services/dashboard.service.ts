/**
 * Admin-only overview (dashboard.overview at EVERY entry point — page, action, service).
 * Read-only module: no mutations, therefore no audit rows (reads are not audited, §3.8).
 * All "this month" counters use UTC calendar-month boundaries; the client renders the
 * month label in the viewer's locale but the boundaries are documented as UTC.
 */
import { ErrorCode, type ActionResult } from '@/types/api'
import type { DashboardOverviewDTO } from '@/types/dashboard'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import { dashboardRepository } from '@/server/repositories/dashboard.repository'
import {
  ONLINE_WINDOW_MINUTES,
  presenceRepository,
} from '@/server/repositories/presence.repository'
import { dashboardOverviewInputSchema } from '../schemas/dashboard.schema'
import { utcMonthWindow } from '../lib/month-window'
import { logger } from '@/lib/logger'

function fail(code: ErrorCode, message: string): ActionResult<never> {
  return { success: false, error: { code, message } }
}

const UNAUTHORIZED = () => fail(ErrorCode.UNAUTHORIZED, 'You must be logged in')
const FORBIDDEN = () =>
  fail(ErrorCode.FORBIDDEN, 'You do not have permission to view the admin overview')

async function requireOverview(): Promise<
  { ok: true; session: ResolvedSession } | { ok: false; result: ActionResult<never> }
> {
  const session = await resolvePermissions({ requireActive: true })
  if (!session) return { ok: false, result: UNAUTHORIZED() }
  if (!session.permissions.includes('dashboard.overview')) return { ok: false, result: FORBIDDEN() }
  return { ok: true, session }
}

/** Build-time constant injected by next.config (avoids bundling package.json server-side). */
const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? '0.0.0'

export async function getDashboardOverview(
  raw: unknown = {}
): Promise<ActionResult<DashboardOverviewDTO>> {
  const gate = await requireOverview()
  if (!gate.ok) return gate.result

  const parsed = dashboardOverviewInputSchema.safeParse(raw ?? {})
  if (!parsed.success) {
    return fail(ErrorCode.VALIDATION_ERROR, parsed.error.issues[0]?.message ?? 'Invalid input data')
  }

  try {
    const now = new Date()
    const { start, endExclusive } = utcMonthWindow(now)
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000)

    const [users, pending, activities, reception, audit, online, recent, ping] = await Promise.all([
      dashboardRepository.userCounts(start),
      dashboardRepository.pendingCounts(),
      dashboardRepository.activityCounts(start, endExclusive),
      dashboardRepository.receptionCounts(start, endExclusive),
      dashboardRepository.auditCounts(since24h),
      presenceRepository.listOnline(ONLINE_WINDOW_MINUTES),
      dashboardRepository.recentActivities(5),
      dashboardRepository.ping(),
    ])

    return {
      success: true,
      data: {
        generated_at: now.toISOString(),
        month_start: start.toISOString(),
        users,
        pending: {
          total: pending.total,
          oldest_submitted_at: pending.oldest_submitted_at?.toISOString() ?? null,
        },
        activities,
        reception,
        audit: {
          total: audit.total,
          last_24h: audit.last_24h,
          latest_at: audit.latest_at?.toISOString() ?? null,
        },
        online: {
          window_minutes: ONLINE_WINDOW_MINUTES,
          users: online.map((u) => ({
            id: u.id,
            full_name: u.full_name,
            email: u.email,
            role_name: u.role_name,
            image: u.image,
            last_seen_at: u.last_seen_at.toISOString(),
          })),
        },
        health: {
          database: ping.ok ? 'ok' : 'down',
          db_latency_ms: ping.latencyMs,
          uptime_seconds: Math.round(process.uptime()),
          node_version: process.version,
          app_version: APP_VERSION,
          environment: process.env.NODE_ENV ?? 'development',
          memory_rss_mb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        },
        recent_activities: recent.map((r) => ({
          id: r.id,
          title: r.title,
          type_name: r.type_name,
          activity_date: r.activity_date.toISOString(),
        })),
      },
    }
  } catch (error) {
    logger.error('Unexpected error in dashboard.getDashboardOverview:', error)
    return fail(ErrorCode.INTERNAL_ERROR, 'An unexpected error occurred')
  }
}
