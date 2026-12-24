import { describe, expect, it } from 'vitest'
import { dashboardOverviewInputSchema } from '@/features/dashboard/schemas/dashboard.schema'
import { utcMonthWindow } from '@/features/dashboard/lib/month-window'

describe('dashboardOverviewInputSchema', () => {
  it('accepts an empty object', () => {
    expect(dashboardOverviewInputSchema.safeParse({}).success).toBe(true)
  })

  it('rejects tampered extra keys (strict)', () => {
    expect(dashboardOverviewInputSchema.safeParse({ role: 'Admin' }).success).toBe(false)
    expect(dashboardOverviewInputSchema.safeParse({ user_id: 'x' }).success).toBe(false)
  })
})

describe('utcMonthWindow', () => {
  it('returns [firstOfMonth, firstOfNextMonth) in UTC', () => {
    const { start, endExclusive } = utcMonthWindow(new Date('2026-12-19T15:00:00.000Z'))
    expect(start.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(endExclusive.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  it('rolls over the year boundary (December → January)', () => {
    const { start, endExclusive } = utcMonthWindow(new Date('2026-12-31T23:59:59.999Z'))
    expect(start.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(endExclusive.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  it('handles January (previous-month rollover)', () => {
    const { start, endExclusive } = utcMonthWindow(new Date('2026-01-01T00:00:00.000Z'))
    expect(start.toISOString()).toBe('2026-01-01T00:00:00.000Z')
    expect(endExclusive.toISOString()).toBe('2026-02-01T00:00:00.000Z')
  })

  it('handles leap-February', () => {
    const { start, endExclusive } = utcMonthWindow(new Date('2028-02-29T12:00:00.000Z'))
    expect(start.toISOString()).toBe('2028-02-01T00:00:00.000Z')
    expect(endExclusive.toISOString()).toBe('2028-03-01T00:00:00.000Z')
  })

  it('uses UTC day boundaries regardless of local timezone offsets', () => {
    // Late-evening instant that is already "next month" in some local timezones.
    const { start } = utcMonthWindow(new Date('2026-06-30T23:30:00.000Z'))
    expect(start.toISOString()).toBe('2026-06-01T00:00:00.000Z')
  })
})
