/**
 * 'use server' contract (Next 16): EVERY export must be an `export async function`.
 *
 * NO action takes a user id — the target row is always the fresh session (no IDOR).
 * The avatar action consumes FormData (multipart) so the File crosses the boundary the
 * standard way; the service re-validates size/type from the bytes themselves.
 */
'use server'

import { ErrorCode, type ActionResult } from '@/types/api'
import type { UserDTO } from '@/types/user'
import {
  getMyProfile,
  getProfileFormOptions,
  removeMyAvatar,
  revokeMySessions,
  updateMyAvatar,
  updateMyProfile,
  type AvatarUpdateResult,
} from '../services/profile.service'
import type { ProfileFormOptions } from '../schemas/profile.schema'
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

export async function myProfileAction(): Promise<ActionResult<UserDTO>> {
  return guard('myProfileAction', () => getMyProfile())
}

export async function profileFormOptionsAction(): Promise<ActionResult<ProfileFormOptions>> {
  return guard('profileFormOptionsAction', () => getProfileFormOptions())
}

export async function updateMyProfileAction(raw: unknown): Promise<ActionResult<UserDTO>> {
  return guard('updateMyProfileAction', () => updateMyProfile(raw))
}

/** multipart form data with an `avatar` File part → validated + stored server-side. */
export async function updateMyAvatarAction(
  formData: FormData
): Promise<ActionResult<AvatarUpdateResult>> {
  const file = formData.get('avatar')
  return guard('updateMyAvatarAction', () => updateMyAvatar(file))
}

export async function removeMyAvatarAction(): Promise<ActionResult<AvatarUpdateResult>> {
  return guard('removeMyAvatarAction', () => removeMyAvatar())
}

/** Sign out everywhere: bumps session_version; the caller's own cookie dies too. */
export async function revokeMySessionsAction(): Promise<ActionResult<{ revoked: true }>> {
  return guard('revokeMySessionsAction', () => revokeMySessions())
}
