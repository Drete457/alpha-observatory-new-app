import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import { resolvePermissions, type ResolvedSession } from '@/server/rbac/resolve-permissions'
import { auditLogRepository } from '@/server/repositories/audit-log.repository'
import { userRepository } from '@/server/repositories/user.repository'
import type { AuditLog, AuditLogDTO, AuditLogFilters } from '@/types/audit-log'
import { maskSensitiveData } from '../lib/mask'
import {
  auditLogDetailSchema,
  auditLogFiltersSchema,
  paginationSchema,
} from '../schemas/logs.schema'
import { logger } from '@/lib/logger'

function fail(code: ErrorCode, message: string, field?: string): ActionResult<never> {
  return { success: false, error: { code, message, ...(field ? { field } : {}) } }
}

const UNAUTHORIZED = () => fail(ErrorCode.UNAUTHORIZED, 'You must be logged in')
const FORBIDDEN = (message = 'You do not have permission to view audit logs') =>
  fail(ErrorCode.FORBIDDEN, message)

const internalError = (op: string, error: unknown): ActionResult<never> => {
  logger.error(`Unexpected error in logs.${op}:`, error)
  return fail(ErrorCode.INTERNAL_ERROR, 'An unexpected error occurred')
}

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

async function requireLogsRead(): Promise<
  { ok: true; session: ResolvedSession } | { ok: false; result: ActionResult<never> }
> {
  const session = await resolvePermissions({ requireActive: true })
  if (!session) return { ok: false, result: UNAUTHORIZED() }
  if (!session.permissions.includes('logs.read')) return { ok: false, result: FORBIDDEN() }
  return { ok: true, session }
}

export async function toAuditLogDtos(rows: AuditLog[]): Promise<AuditLogDTO[]> {
  const userIds = [
    ...new Set(rows.map((r) => r.user_id).filter((id): id is string => typeof id === 'string')),
  ]
  const userRows = await userRepository.findUsersByIds(userIds)
  const userById = new Map(userRows.map((u) => [u.id, u]))

  return rows.map((r) => {
    const actor = r.user_id ? userById.get(r.user_id) : undefined
    return {
      id: r.id,
      action: r.action,
      user: actor ? { id: actor.id, full_name: actor.full_name } : null,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      previous_data: maskSensitiveData(r.previous_data),
      new_data: maskSensitiveData(r.new_data),
      ip_address: r.ip_address,
      user_agent: r.user_agent,
      occurred_at: r.occurred_at.toISOString(),
    }
  })
}

// ---------------------------------------------------------------------------
// Read paths (logs.read everywhere — the whole module is read-only)
// ---------------------------------------------------------------------------

export async function listAuditLogs(
  rawFilters: unknown,
  rawPagination: unknown
): Promise<ActionResult<PaginatedResponse<AuditLogDTO>>> {
  const gate = await requireLogsRead()
  if (!gate.ok) return gate.result

  try {
    const filtersParsed = auditLogFiltersSchema.safeParse(rawFilters ?? {})
    if (!filtersParsed.success) return zodIssue(filtersParsed.error)
    const pagination = paginationSchema.safeParse(rawPagination ?? {})
    if (!pagination.success) return zodIssue(pagination.error)

    const page = await auditLogRepository.findLogPage(
      filtersParsed.data as AuditLogFilters,
      pagination.data
    )
    return { success: true, data: { ...page, data: await toAuditLogDtos(page.data) } }
  } catch (error) {
    return internalError('listAuditLogs', error)
  }
}

/** Full (masked) payload of one audit row — detail dialog. Unknown id → NOT_FOUND. */
export async function getAuditLogDetail(raw: unknown): Promise<ActionResult<AuditLogDTO>> {
  const gate = await requireLogsRead()
  if (!gate.ok) return gate.result

  try {
    const parsed = auditLogDetailSchema.safeParse(raw)
    if (!parsed.success) return zodIssue(parsed.error)

    const row = await auditLogRepository.findById(parsed.data.id)
    if (!row) return fail(ErrorCode.NOT_FOUND, 'Audit log entry not found')
    const [dto] = await toAuditLogDtos([row])
    return { success: true, data: dto! }
  } catch (error) {
    return internalError('getAuditLogDetail', error)
  }
}

/** Filter Select options: distinct entity_types + attributable actors (logs.read). */
export async function getLogFilterOptions(): Promise<
  ActionResult<{ entity_types: string[]; users: Array<{ id: string; full_name: string }> }>
> {
  const gate = await requireLogsRead()
  if (!gate.ok) return gate.result

  try {
    const [entityTypes, actors] = await Promise.all([
      auditLogRepository.listEntityTypes(),
      auditLogRepository.listActors(),
    ])
    return { success: true, data: { entity_types: entityTypes, users: actors } }
  } catch (error) {
    return internalError('getLogFilterOptions', error)
  }
}
