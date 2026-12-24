import { z } from 'zod'

/** No user-controlled filters yet — strict empty object rejects tampered payloads. */
export const dashboardOverviewInputSchema = z.object({}).strict()

export type DashboardOverviewInput = z.infer<typeof dashboardOverviewInputSchema>
