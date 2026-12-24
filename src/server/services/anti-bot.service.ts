import { logger } from '@/lib/logger'

/**
 * Verify a Turnstile token against the siteverify endpoint. true = human.
 *
 * Fail-closed contract: missing/placeholder secret or a
 * siteverify network failure rejects the submission in EVERY environment. The only
 * bypass is the explicit opt-in ANTIBOT_DEV_BYPASS=1 (local development without keys
 * or network) — never implicit from NODE_ENV, so a misconfigured public deployment
 * can't silently lose bot protection.
 */
function devBypassEnabled(): boolean {
  return process.env.ANTIBOT_DEV_BYPASS === '1' && process.env.NODE_ENV !== 'production'
}

export async function verifyTurnstile(token: string, ip: string | null): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY

  if (!secret || secret.startsWith('replace-with')) {
    if (devBypassEnabled()) {
      logger.warn('[anti-bot] ANTIBOT_DEV_BYPASS=1 — skipping verification (dev only)')
      return true
    }
    logger.error('[anti-bot] TURNSTILE_SECRET_KEY missing — failing closed')
    return false
  }

  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Never hang the public form if Cloudflare is slow/unreachable.
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        secret,
        response: token,
        ...(ip ? { remoteip: ip } : {}),
      }),
    })
    if (!response.ok) {
      logger.error('[anti-bot] siteverify HTTP error', { status: response.status })
      return false
    }
    const data = (await response.json()) as { success?: boolean }
    return data.success === true
  } catch (error) {
    // Network failure reaching Cloudflare: fail closed unless the explicit dev bypass.
    logger.error('[anti-bot] siteverify request failed', error)
    return devBypassEnabled()
  }
}
