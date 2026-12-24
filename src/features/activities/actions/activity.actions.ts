'use server'

import { ErrorCode, type ActionResult, type PaginatedResponse } from '@/types/api'
import type {
  ActivityDTO,
  ActivityParticipantDTO,
  ActivityType,
  ActivityTypeWithUsage,
} from '@/types/activity'
import type { ActivityFormOptions } from '../schemas/activity.schema'
import {
  addParticipant,
  createActivity,
  createActivityType,
  deleteActivity,
  deleteActivityType,
  getActivityDetail,
  getActivityFormOptions,
  listActivities,
  listActivityTypes,
  listParticipants,
  removeParticipant,
  updateActivity,
  updateActivityType,
} from '../services/activity.service'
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

// --- activities ------------------------------------------------------------

export async function listActivitiesAction(
  filters: unknown,
  pagination: unknown
): Promise<ActionResult<PaginatedResponse<ActivityDTO>>> {
  return guard('listActivitiesAction', () => listActivities(filters, pagination))
}

export async function activityDetailAction(id: string): Promise<ActionResult<ActivityDTO>> {
  return guard('activityDetailAction', () => getActivityDetail(id))
}

export async function activityFormOptionsAction(): Promise<ActionResult<ActivityFormOptions>> {
  return guard('activityFormOptionsAction', () => getActivityFormOptions())
}

export async function createActivityAction(raw: unknown): Promise<ActionResult<ActivityDTO>> {
  return guard('createActivityAction', () => createActivity(raw))
}

export async function updateActivityAction(raw: unknown): Promise<ActionResult<ActivityDTO>> {
  return guard('updateActivityAction', () => updateActivity(raw))
}

export async function deleteActivityAction(raw: unknown): Promise<ActionResult<{ id: string }>> {
  return guard('deleteActivityAction', () => deleteActivity(raw))
}

// --- participants ----------------------------------------------------------

export async function listParticipantsAction(
  activityId: string
): Promise<ActionResult<ActivityParticipantDTO[]>> {
  return guard('listParticipantsAction', () => listParticipants(activityId))
}

export async function addParticipantAction(
  raw: unknown
): Promise<ActionResult<ActivityParticipantDTO>> {
  return guard('addParticipantAction', () => addParticipant(raw))
}

export async function removeParticipantAction(
  raw: unknown
): Promise<ActionResult<{ activity_id: string; user_id: string }>> {
  return guard('removeParticipantAction', () => removeParticipant(raw))
}

// --- activity types (catalog) ----------------------------------------------

export async function listActivityTypesAction(
  includeInactive?: unknown
): Promise<ActionResult<ActivityTypeWithUsage[]>> {
  const flag = includeInactive === false || includeInactive === 'false' ? false : true
  return guard('listActivityTypesAction', () => listActivityTypes(flag))
}

export async function createActivityTypeAction(raw: unknown): Promise<ActionResult<ActivityType>> {
  return guard('createActivityTypeAction', () => createActivityType(raw))
}

export async function updateActivityTypeAction(raw: unknown): Promise<ActionResult<ActivityType>> {
  return guard('updateActivityTypeAction', () => updateActivityType(raw))
}

export async function deleteActivityTypeAction(
  raw: unknown
): Promise<ActionResult<{ id: string }>> {
  return guard('deleteActivityTypeAction', () => deleteActivityType(raw))
}
