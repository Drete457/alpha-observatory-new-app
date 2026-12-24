'use server'

import { headers } from 'next/headers'
import { ErrorCode, type ActionResult } from '@/types/api'
import {
  submitRegistration,
  type SubmitRegistrationPayload,
  type SubmitRegistrationResult,
} from '../services/registration.service'
import { logger } from '@/lib/logger'

export async function submitRegistrationAction(
  payload: SubmitRegistrationPayload
): Promise<ActionResult<SubmitRegistrationResult>> {
  try {
    return await submitRegistration(payload, await headers())
  } catch (error) {
    logger.error('Unexpected error in submitRegistrationAction:', error)
    return {
      success: false,
      error: { code: ErrorCode.INTERNAL_ERROR, message: 'An unexpected error occurred.' },
    }
  }
}
