import { headers } from 'next/headers'
import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import { NotFoundError } from '@/lib/errors'
import { auditContextFromRequest } from '@/server/services/audit.service'
import { rateLimitService, SERVER_ACTION_RATE_LIMIT } from '@/server/services/rate-limit.service'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import { receptionRepository } from '@/server/repositories/reception.repository'
import { userRepository } from '@/server/repositories/user.repository'
import type {
  CreateReceptionEntryInput,
  ReceptionEntry,
  ReceptionEntryDTO,
  ReceptionFilters,
} from '@/types/reception'
import {
  createReceptionEntrySchema,
  receptionDetailSchema,
  receptionFiltersSchema,
  paginationSchema,
  type ReceptionFormOptions,
} from '../schemas/reception.schema'
import { logger } from '@/lib/logger'

async function currentSession(): Promise<ResolvedSession | null> {
  return resolvePermissions({ requireActive: true })
}

function fail(code: ErrorCode, message: string, field?: string): ActionResult<never> {
  return { success: false, error: { code, message, ...(field ? { field } : {}) } }
}

const UNAUTHORIZED = () => fail(ErrorCode.UNAUTHORIZED, 'You must be logged in')
const FORBIDDEN = (message = 'You do not have permission to perform this action') =>
  fail(ErrorCode.FORBIDDEN, message)
const RATE_LIMITED = () =>
  fail(ErrorCode.RATE_LIMIT_EXCEEDED, 'Too many requests. Please slow down.')
const internalError = (op: string, error: unknown): ActionResult<never> => {
  logger.error(`Unexpected error in reception.${op}:`, error)
  return fail(ErrorCode.INTERNAL_ERROR, 'An unexpected error occurred')
}

/** First Zod issue → VALIDATION_ERROR with the offending field (action pattern). */
function zodIssue(error: {
  issues: ReadonlyArray<{ message: string; path: ReadonlyArray<PropertyKey> }>
}): ActionResult<never> {
  const first = error.issues[0]
  return fail(
    ErrorCode.VALIDATION_ERROR,
    first?.message ?? 'Invalid input data',
    first ? first.path.map(String).join('.') : undefined
  )
}

/** Repository/contract errors → ActionResult shapes (race-safe backstops). */
function mapKnownError(error: unknown): ActionResult<never> | null {
  if (error instanceof NotFoundError) {
    return fail(ErrorCode.NOT_FOUND, error.message)
  }
  return null
}

function rateLimit(session: ResolvedSession, bucket: string): Promise<boolean> {
  return rateLimitService.checkLimit(
    `reception:${bucket}:${session.userId}`,
    SERVER_ACTION_RATE_LIMIT.max,
    SERVER_ACTION_RATE_LIMIT.windowMs
  )
}

export async function toReceptionDtos(rows: ReceptionEntry[]): Promise<ReceptionEntryDTO[]> {
  const userIds = [
    ...new Set(
      rows
        .flatMap((r) => [r.user_id, r.created_by_id])
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    ),
  ]
  const userRows = await userRepository.findUsersByIds(userIds)
  const userById = new Map(userRows.map((u) => [u.id, u]))
  const ref = (id: string | null) => (id ? (userById.get(id) ?? null) : null)

  return rows.map((r) => {
    const user = ref(r.user_id)
    const createdBy = ref(r.created_by_id)
    return {
      id: r.id,
      entry_date: r.entry_date.toISOString(),
      user: user ? { id: user.id, full_name: user.full_name } : null,
      visitor_name: r.visitor_name,
      purpose: r.purpose,
      notes: r.notes,
      created_by: createdBy
        ? { id: createdBy.id, full_name: createdBy.full_name }
        : { id: r.created_by_id ?? '', full_name: '(deleted user)' },
      created_at: r.created_at.toISOString(),
    }
  })
}

// ---------------------------------------------------------------------------
// Read path
// ---------------------------------------------------------------------------

export async function listReceptionEntries(
  rawFilters: unknown,
  rawPagination: unknown
): Promise<ActionResult<PaginatedResponse<ReceptionEntryDTO>>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('reception.read')) return FORBIDDEN()

    const filtersParse = receptionFiltersSchema.safeParse(rawFilters ?? {})
    if (!filtersParse.success) return zodIssue(filtersParse.error)
    const paginationParse = paginationSchema.safeParse(rawPagination ?? {})
    if (!paginationParse.success) return zodIssue(paginationParse.error)

    const page = await receptionRepository.findEntryPage(
      filtersParse.data as ReceptionFilters,
      paginationParse.data
    )
    const dtos = await toReceptionDtos(page.data)
    return { success: true, data: { ...page, data: dtos } }
  } catch (error) {
    return internalError('listReceptionEntries', error)
  }
}

/** Single entry for the detail page (reception.read). */
export async function getReceptionDetail(id: string): Promise<ActionResult<ReceptionEntryDTO>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('reception.read')) return FORBIDDEN()

    const parsed = receptionDetailSchema.safeParse({ id })
    if (!parsed.success) return zodIssue(parsed.error)

    const entry = await receptionRepository.findById(parsed.data.id)
    if (!entry) return fail(ErrorCode.NOT_FOUND, 'Reception entry not found')
    const [dto] = await toReceptionDtos([entry])
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('getReceptionDetail', error)
  }
}

/** Form options: collaborator picker (first ≤100 active users). reception.read. */
export async function getReceptionFormOptions(): Promise<ActionResult<ReceptionFormOptions>> {
  try {
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('reception.read')) return FORBIDDEN()

    const usersPage = await userRepository.findAll({}, { limit: 100 })
    return {
      success: true,
      data: {
        users: usersPage.data.map((u) => ({ id: u.id, full_name: u.full_name })),
      },
    }
  } catch (error) {
    return internalError('getReceptionFormOptions', error)
  }
}

// ---------------------------------------------------------------------------
// Write path
// ---------------------------------------------------------------------------

export async function createReceptionEntry(raw: unknown): Promise<ActionResult<ReceptionEntryDTO>> {
  try {
    const reqHeaders = await headers() // dynamic IO before any cached read (Next 16)
    const session = await currentSession()
    if (!session) return UNAUTHORIZED()
    if (!session.permissions.includes('reception.write')) return FORBIDDEN()
    if (!(await rateLimit(session, 'create'))) return RATE_LIMITED()

    const parsed = createReceptionEntrySchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)
    const data = parsed.data

    if (data.user_id) {
      const user = await userRepository.findById(data.user_id)
      if (!user) {
        return fail(ErrorCode.VALIDATION_ERROR, 'Unknown user', 'user_id')
      }
    }

    const ctx = auditContextFromRequest(session.userId, reqHeaders)
    const input: CreateReceptionEntryInput = {
      entry_date: data.entry_date,
      ...(data.user_id ? { user_id: data.user_id } : {}),
      ...(data.visitor_name ? { visitor_name: data.visitor_name } : {}),
      ...(data.purpose !== undefined && data.purpose !== null ? { purpose: data.purpose } : {}),
      ...(data.notes !== undefined && data.notes !== null ? { notes: data.notes } : {}),
    }
    const created = await receptionRepository.create(input, ctx)
    const [dto] = await toReceptionDtos([created])
    return { success: true, data: dto! }
  } catch (error) {
    return mapKnownError(error) ?? internalError('createReceptionEntry', error)
  }
}
