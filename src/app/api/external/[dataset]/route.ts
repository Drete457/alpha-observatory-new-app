/**
 * External READ-ONLY data API for AI/automation clients.
 *
 *   GET /api/external/users?limit=50&cursor=…&search=…
 *   GET /api/external/activities?…
 *   GET /api/external/countries?search=…
 *   Authorization: Bearer aoat_…   (Admin-issued token, max 7 days validity)
 *
 * Defense-in-depth: the proxy matcher excludes /api, so ALL auth/authz/rate-limit
 * enforcement lives here (token hash lookup + expiry in external-api.service).
 * No session cookies are read — this route is machine-to-machine only.
 */
import { connection } from 'next/server'
import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { ErrorCode } from '@/types/api'
import {
  authenticateExternalToken,
  queryExternalDataset,
} from '@/server/services/external-api.service'
import { EXTERNAL_DATASETS } from '@/types/access-token'
import { logger } from '@/lib/logger'

export const instant = false

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(200).optional(),
  search: z.string().trim().max(200).optional(),
})

function errorJson(code: ErrorCode, message: string, status: number, field?: string) {
  return NextResponse.json(
    { success: false, error: { code, message, ...(field ? { field } : {}) } },
    { status, headers: { 'Cache-Control': 'no-store' } }
  )
}

export async function GET(
  request: NextRequest,
  { params }: Readonly<{ params: Promise<{ dataset: string }> }>
) {
  await connection()

  try {
    const token = await authenticateExternalToken(
      request.headers.get('authorization'),
      request.headers
    )
    if (!token) {
      return errorJson(ErrorCode.UNAUTHORIZED, 'Valid Bearer access token required', 401)
    }

    const { dataset } = await params
    if (!(EXTERNAL_DATASETS as readonly string[]).includes(dataset)) {
      return errorJson(
        ErrorCode.NOT_FOUND,
        `Unknown dataset. Available: ${EXTERNAL_DATASETS.join(', ')}`,
        404
      )
    }

    const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      return errorJson(
        ErrorCode.VALIDATION_ERROR,
        first?.message ?? 'Invalid query parameters',
        400,
        first ? first.path.join('.') : undefined
      )
    }

    const outcome = await queryExternalDataset(token, dataset, parsed.data, request.headers)
    if (!outcome.ok) {
      if (outcome.reason === 'RATE_LIMITED') {
        return errorJson(ErrorCode.RATE_LIMIT_EXCEEDED, 'Too many requests. Slow down.', 429)
      }
      return errorJson(ErrorCode.NOT_FOUND, 'Unknown dataset', 404)
    }

    return NextResponse.json(
      {
        success: true,
        data: outcome.result.rows,
        nextCursor: outcome.result.nextCursor,
        dataset: outcome.result.dataset,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    logger.error('[external-api] request failed:', error)
    return errorJson(ErrorCode.INTERNAL_ERROR, 'Unexpected error. Try again.', 500)
  }
}
