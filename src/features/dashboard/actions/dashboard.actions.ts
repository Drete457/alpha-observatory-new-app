/**
 * 'use server' contract (Next 16): EVERY export must be an `export async function`.
 */
'use server'

import { ErrorCode, type ActionResult } from '@/types/api'
import type { DashboardOverviewDTO } from '@/types/dashboard'
import { getDashboardOverview } from '../services/dashboard.service'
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

/** Polled by the admin overview (TanStack Query) — RBAC enforced inside the service. */
export async function dashboardOverviewAction(): Promise<ActionResult<DashboardOverviewDTO>> {
  return guard('dashboardOverviewAction', () => getDashboardOverview({}))
}
