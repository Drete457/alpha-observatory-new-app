/**
 * 'use server' contract (Next 16): EVERY export must be an `export async function`.
 */
'use server'

import { ErrorCode, type ActionResult } from '@/types/api'
import type { AccessTokenDTO, CreatedAccessToken } from '@/types/access-token'
import {
  deleteAccessToken,
  generateAccessToken,
  listAccessTokens,
} from '../services/access-token.service'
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

// api_access_tokens — settings.manage (Admin)
export async function listAccessTokensAction(): Promise<ActionResult<AccessTokenDTO[]>> {
  return guard('listAccessTokensAction', () => listAccessTokens())
}

export async function generateAccessTokenAction(
  raw: unknown
): Promise<ActionResult<CreatedAccessToken>> {
  return guard('generateAccessTokenAction', () => generateAccessToken(raw))
}

export async function deleteAccessTokenAction(raw: unknown): Promise<ActionResult<{ id: string }>> {
  return guard('deleteAccessTokenAction', () => deleteAccessToken(raw))
}
