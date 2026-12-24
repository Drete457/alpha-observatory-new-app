/**
 * Server-side heartbeat throttle for the (shell) layout. The DB UPSERT itself is
 * cheap and monotonic; this map merely avoids issuing one write per request.
 * Per-process by design — a second instance just writes its own first heartbeat.
 */
import { PRESENCE_THROTTLE_MS, presenceRepository } from '@/server/repositories/presence.repository'
import { logger } from '@/lib/logger'

const globalForPresence = globalThis as unknown as { __presenceLastTouch?: Map<string, number> }
const lastTouch = globalForPresence.__presenceLastTouch ?? new Map<string, number>()
if (process.env.NODE_ENV !== 'production') {
  globalForPresence.__presenceLastTouch = lastTouch
}

/**
 * Best-effort presence heartbeat — NEVER let telemetry break a page render.
 * Bounded map: entries older than 10× the throttle window are pruned opportunistically.
 */
export async function trackPresence(userId: string): Promise<void> {
  const now = Date.now()
  const previous = lastTouch.get(userId)
  if (previous !== undefined && now - previous < PRESENCE_THROTTLE_MS) return
  lastTouch.set(userId, now)

  if (lastTouch.size > 1000) {
    for (const [id, at] of lastTouch) {
      if (now - at > PRESENCE_THROTTLE_MS * 10) lastTouch.delete(id)
    }
  }

  try {
    await presenceRepository.touch(userId)
  } catch (error) {
    // Roll the throttle back so the next request retries.
    lastTouch.delete(userId)
    logger.warn('[presence] heartbeat failed (non-fatal):', error)
  }
}
