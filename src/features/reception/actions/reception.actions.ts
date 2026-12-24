/**
 * 'use server' contract (Next 16): EVERY export must be an `export async function`.
 */
'use server'

import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import type { ReceptionEntryDTO } from '@/types/reception'
import type { ReceptionFormOptions } from '../schemas/reception.schema'
import {
  createReceptionEntry,
  getReceptionDetail,
  getReceptionFormOptions,
  listReceptionEntries,
} from '../services/reception.service'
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

export async function listReceptionEntriesAction(
  filters: unknown,
  pagination: unknown
): Promise<ActionResult<PaginatedResponse<ReceptionEntryDTO>>> {
  return guard('listReceptionEntriesAction', () => listReceptionEntries(filters, pagination))
}

export async function receptionDetailAction(id: string): Promise<ActionResult<ReceptionEntryDTO>> {
  return guard('receptionDetailAction', () => getReceptionDetail(id))
}

export async function receptionFormOptionsAction(): Promise<ActionResult<ReceptionFormOptions>> {
  return guard('receptionFormOptionsAction', () => getReceptionFormOptions())
}

export async function createReceptionEntryAction(
  raw: unknown
): Promise<ActionResult<ReceptionEntryDTO>> {
  return guard('createReceptionEntryAction', () => createReceptionEntry(raw))
}
