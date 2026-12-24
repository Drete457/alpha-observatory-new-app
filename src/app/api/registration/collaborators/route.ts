/**
 * PUBLIC, anonymous, READ-ONLY picker source for the registration form's
 * "contacted by" combobox. Deliberately minimal surface:
 *  - returns ONLY { id, full_name } of ACTIVE, non-deleted users (never emails);
 *  - Zod-capped query (short term, page ≤ 50, opaque cursor);
 *  - per-visitor rate limit (trusted IP when TRUSTED_PROXY_HOPS ≥ 1, else the
 *    reg_bucket cookie partition, else a shared short-window fallback);
 *  - no-store: the roster must never be cached by shared caches.
 * The submitted contacted_by_id is re-validated server-side in the registration
 * service (this endpoint is UX, not an authorization boundary).
 *
 * Dynamic route (connection): never cached/prerendered under cacheComponents.
 */
import { connection } from 'next/server'
import { NextResponse, type NextRequest } from 'next/server'
import { ErrorCode } from '@/types/api'
import { extractRequestContext } from '@/server/auth/utils'
import {
  rateLimitService,
  regBucketFromCookieHeader,
  collaboratorSearchBucketKey,
  COLLABORATOR_SEARCH_RATE_LIMIT,
} from '@/server/services/rate-limit.service'
import { userRepository } from '@/server/repositories/user.repository'
import { collaboratorSearchSchema } from '@/features/registration/schemas/registration.schema'
import { logger } from '@/lib/logger'

// Blocking dynamic route (cacheComponents): per-request DB query.
export const instant = false

export async function GET(request: NextRequest) {
  await connection()

  const { ip } = extractRequestContext(request.headers)
  const regBucket = regBucketFromCookieHeader(request.headers.get('cookie'))
  const allowed = await rateLimitService.checkLimit(
    collaboratorSearchBucketKey(ip, regBucket),
    COLLABORATOR_SEARCH_RATE_LIMIT.max,
    COLLABORATOR_SEARCH_RATE_LIMIT.windowMs
  )
  if (!allowed) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: ErrorCode.RATE_LIMIT_EXCEEDED,
          message: 'Too many searches. Try again shortly.',
        },
      },
      { status: 429 }
    )
  }

  const parsed = collaboratorSearchSchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams)
  )
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return NextResponse.json(
      {
        success: false,
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message: first?.message ?? 'Invalid search parameters',
          field: first ? first.path.join('.') : undefined,
        },
      },
      { status: 400 }
    )
  }

  try {
    const page = await userRepository.searchActiveCollaborators(parsed.data.q ?? '', {
      limit: parsed.data.limit ?? 20,
      cursor: parsed.data.cursor,
    })
    return NextResponse.json(
      { success: true, data: page },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    logger.error('[registration/collaborators] search failed:', error)
    return NextResponse.json(
      {
        success: false,
        error: { code: ErrorCode.INTERNAL_ERROR, message: 'Search failed. Try again.' },
      },
      { status: 500 }
    )
  }
}
