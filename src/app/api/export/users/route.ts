/**
 * Audit: exports have no table mutation to hook, so the 'export' row is one of the
 * PERMITTED manual audit writes (audit.service writeExportAuditRow — same pinned-tx
 * contract as login/logout). The audit row is written BEFORE the stream starts (the
 * response status is final then); an audit outage is logged, never blocks the download.
 *
 * Dynamic route (connection + session): never cached/prerendered.
 */
import { connection } from 'next/server'
import { NextResponse, type NextRequest } from 'next/server'
import { ErrorCode } from '@/types/api'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { auditContextFromRequest, writeExportAuditRow } from '@/server/services/audit.service'
import { buildUsersCsv } from '@/server/services/csv-export.service'
import { userExportSchema } from '@/features/users/schemas/user.schema'
import { endOfDayIso } from '@/features/activities/lib/display'
import type { UserFilters } from '@/types/user'
import { logger } from '@/lib/logger'

// Blocking dynamic route (cacheComponents): session read + per-request query.
export const instant = false

export async function GET(request: NextRequest) {
  // Request-time data + session required (cacheComponents).
  await connection()

  const session = await resolvePermissions({ requireActive: true })
  if (!session) {
    return NextResponse.json(
      {
        success: false,
        error: { code: ErrorCode.UNAUTHORIZED, message: 'Authentication required' },
      },
      { status: 401 }
    )
  }
  if (!session.permissions.includes('users.read') || !session.permissions.includes('exports.csv')) {
    return NextResponse.json(
      {
        success: false,
        error: { code: ErrorCode.FORBIDDEN, message: 'Missing users.read/exports.csv permission' },
      },
      { status: 403 }
    )
  }

  const parsed = userExportSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return NextResponse.json(
      {
        success: false,
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message: first?.message ?? 'Invalid export parameters',
          field: first ? first.path.join('.') : undefined,
        },
      },
      { status: 400 }
    )
  }

  const { activity_from, activity_to, ...filterFields } = parsed.data
  const filters: UserFilters = filterFields

  const window = {
    from: activity_from,
    to: activity_to ? (endOfDayIso(activity_to.slice(0, 10)) ?? activity_to) : undefined,
  }

  try {
    const { stream, rows } = await buildUsersCsv(filters, window)

    const ctx = auditContextFromRequest(session.userId, request.headers)
    await writeExportAuditRow({
      userId: session.userId,
      ctx,
      rows,
      filters: filterFields,
    })

    const stamp = new Date().toISOString().slice(0, 10)
    return new NextResponse(stream as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="alpha-observatory-users-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    logger.error('[export/users] failed:', error)
    return NextResponse.json(
      {
        success: false,
        error: { code: ErrorCode.INTERNAL_ERROR, message: 'Export failed. Try again.' },
      },
      { status: 500 }
    )
  }
}
