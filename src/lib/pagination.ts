/**
 * The cursor is opaque to clients but carries no secret (it is just the id); base64 is for
 * URL-safety per the decision doc, not encryption. Invalid cursors degrade to "no cursor"
 * (first page) rather than throwing — callers validate shape with Zod separately.
 */
import type { PaginatedResponse, PaginationParams } from '@/types/api'

export const PAGINATION_DEFAULT_LIMIT = 20
export const PAGINATION_MAX_LIMIT = 100

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return PAGINATION_DEFAULT_LIMIT
  const int = Math.trunc(limit)
  if (int < 1) return 1
  return Math.min(int, PAGINATION_MAX_LIMIT)
}

/** Parse PaginationParams into a safe { limit, cursor } pair for repository queries. */
export function resolvePagination(params: PaginationParams = {}): {
  limit: number
  cursor: string | null
} {
  return {
    limit: clampLimit(params.limit),
    cursor: decodeCursor(params.cursor),
  }
}

export function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf-8').toString('base64url')
}

export function decodeCursor(cursor: string | undefined | null): string | null {
  if (!cursor) return null
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf-8')
    // Only accept the documented cursor shape: CHAR(36) UUID. Anything else (tampered,
    // truncated, or SQL-shaped) is treated as absent → first page.
    if (
      !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(decoded)
    ) {
      return null
    }
    return decoded
  } catch {
    return null
  }
}

/**
 * Build the response envelope from a limit+1 fetch: the extra probe row signals
 * hasNextPage and is dropped from `data`. previousCursor is the first row's id when the
 * request carried a cursor (i.e. we know a previous page exists by construction).
 */
export function buildPaginatedResponse<T extends { id: string }>(
  rows: T[],
  { limit, cursor }: { limit: number; cursor: string | null }
): PaginatedResponse<T> {
  const hasNextPage = rows.length > limit
  const data = hasNextPage ? rows.slice(0, limit) : rows
  return {
    data,
    nextCursor: hasNextPage ? encodeCursor(data[data.length - 1].id) : null,
    previousCursor: cursor ? encodeCursor(cursor) : null,
    hasNextPage,
    hasPreviousPage: cursor !== null,
  }
}
