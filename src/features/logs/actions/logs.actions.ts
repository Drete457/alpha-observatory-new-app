/**
 * 'use server' contract (Next 16): EVERY export must be an `export async function`.
 */
'use server'

import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import type { AuditLogDTO } from '@/types/audit-log'
import {
  getAuditLogDetail,
  getLogFilterOptions,
  listAuditLogs,
} from '../services/audit-log.service'
import { logger } from '@/lib/logger'

async function guard<T>(op: string, run: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await run()
  } catch (error) {
    logger.error(`Unexpected error in ${op}:`, error)
    return {
      success: false,
      error: { code: ErrorCode.INTERNAL_ERROR, message: 'An unexpected error occurred' },
    }
  }
}

export async function listAuditLogsAction(
  filters: unknown,
  pagination: unknown
): Promise<ActionResult<PaginatedResponse<AuditLogDTO>>> {
  return guard('listAuditLogsAction', () => listAuditLogs(filters, pagination))
}

export async function auditLogDetailAction(id: string): Promise<ActionResult<AuditLogDTO>> {
  return guard('auditLogDetailAction', () => getAuditLogDetail({ id }))
}

export async function logFilterOptionsAction(): Promise<
  ActionResult<{ entity_types: string[]; users: Array<{ id: string; full_name: string }> }>
> {
  return guard('logFilterOptionsAction', () => getLogFilterOptions())
}
