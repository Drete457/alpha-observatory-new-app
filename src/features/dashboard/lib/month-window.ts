/**
 * UTC calendar-month window [start, nextStart) containing `now`.
 * Pure helper — unit-tested without importing the server-only service graph.
 */
export function utcMonthWindow(now: Date): { start: Date; endExclusive: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const endExclusive = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  return { start, endExclusive }
}
