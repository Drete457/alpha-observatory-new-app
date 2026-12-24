'use server'

import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import type { PendingRegistrationDTO } from '@/types/pending-registration'
import type { UserDTO } from '@/types/user'
import {
  approveRegistration,
  getPendingDetail,
  listPending,
  rejectRegistration,
} from '../services/approval.service'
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

export async function listPendingAction(
  filters: unknown,
  pagination: unknown
): Promise<ActionResult<PaginatedResponse<PendingRegistrationDTO>>> {
  return guard('listPendingAction', () => listPending(filters, pagination))
}

export async function pendingDetailAction(
  id: string
): Promise<ActionResult<PendingRegistrationDTO>> {
  return guard('pendingDetailAction', () => getPendingDetail(id))
}

export async function approveRegistrationAction(raw: unknown): Promise<ActionResult<UserDTO>> {
  return guard('approveRegistrationAction', () => approveRegistration(raw))
}

export async function rejectRegistrationAction(
  raw: unknown
): Promise<ActionResult<{ id: string }>> {
  return guard('rejectRegistrationAction', () => rejectRegistration(raw))
}
