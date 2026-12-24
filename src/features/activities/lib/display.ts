import type { ActivityDTO } from '@/types/activity'

/** ActivityDTO → the string-shaped defaults the RHF edit form uses ('' = unset). */
export function dtoToActivityFormValues(activity: ActivityDTO): Record<string, string> {
  return {
    activity_type_id: activity.activity_type.id,
    // <input type="date"> needs YYYY-MM-DD; DTO dates are UTC ISO.
    activity_date: activity.activity_date.slice(0, 10),
    title: activity.title,
    notes: activity.notes ?? '',
  }
}

/**
 * Inclusive date-range end for the lte() comparison: a day-picked date_to covers the
 * WHOLE day, so midnight alone (what dateOnlyToIso produces) would drop same-day
 * activities scheduled later. Converts YYYY-MM-DD → that day's 23:59:59.999Z.
 * Non-day shapes pass through untouched (undefined = filter not applied).
 */
export function endOfDayIso(dateOnly: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return undefined
  const end = new Date(`${dateOnly}T00:00:00.000Z`)
  if (Number.isNaN(end.getTime())) return undefined
  end.setUTCDate(end.getUTCDate() + 1)
  end.setUTCMilliseconds(-1)
  return end.toISOString()
}
