'use server'

import { ErrorCode, type ActionResult } from '@/types/api'
import type { UserDTO } from '@/types/user'
import {
  createUser,
  deleteUser,
  getUserFormOptions,
  listUsers,
  removeUserAvatar,
  updateUser,
  updateUserAvatar,
  type ListUsersResult,
  type UserAvatarUpdateResult,
} from '../services/user.service'
import type { UserFormOptions } from '../schemas/user.schema'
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

// 'use server' contract: EVERY export must be an async function (Next 16 action compiler;
// sync wrappers returning a Promise are rejected and the module ships zero exports).
export async function listUsersAction(
  filters: unknown,
  pagination: unknown
): Promise<ActionResult<ListUsersResult>> {
  return guard('listUsersAction', () => listUsers(filters, pagination))
}

export async function createUserAction(raw: unknown): Promise<ActionResult<UserDTO>> {
  return guard('createUserAction', () => createUser(raw))
}

export async function updateUserAction(raw: unknown): Promise<ActionResult<UserDTO>> {
  return guard('updateUserAction', () => updateUser(raw))
}

export async function deleteUserAction(raw: unknown): Promise<ActionResult<{ id: string }>> {
  return guard('deleteUserAction', () => deleteUser(raw))
}

export async function userFormOptionsAction(): Promise<ActionResult<UserFormOptions>> {
  return guard('userFormOptionsAction', () => getUserFormOptions())
}

/**
 * Managed photo upload (edit form only): multipart form data with an `avatar` File
 * part + the target user id. users.write is enforced in the service; the id is
 * Zod-validated there too (never trusted from the client).
 */
export async function updateUserAvatarAction(
  id: unknown,
  formData: FormData
): Promise<ActionResult<UserAvatarUpdateResult>> {
  const file = formData.get('avatar')
  return guard('updateUserAvatarAction', () => updateUserAvatar(id, file))
}

export async function removeUserAvatarAction(
  id: unknown
): Promise<ActionResult<UserAvatarUpdateResult>> {
  return guard('removeUserAvatarAction', () => removeUserAvatar(id))
}
