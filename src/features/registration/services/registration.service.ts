import { ErrorCode, type ActionResult } from '@/types/api'
import { AlreadyExistsError } from '@/lib/errors'
import { extractRequestContext } from '@/server/auth/utils'
import {
  rateLimitService,
  registrationBucketKey,
  regBucketFromCookieHeader,
  REGISTRATION_RATE_LIMIT,
  REGISTRATION_NO_IP_RATE_LIMIT,
} from '@/server/services/rate-limit.service'
import { verifyTurnstile } from '@/server/services/anti-bot.service'
import { pendingRegistrationRepository } from '@/server/repositories/pending-registration.repository'
import { userRepository } from '@/server/repositories/user.repository'
import { settingsRepository } from '@/server/repositories/settings.repository'
import type { SocialFormEntry } from '@/types/social'
import { submitRegistrationSchema } from '../schemas/registration.schema'

/** ActionResult data: opaque confirmation handle only; nothing sensitive (rule 4). */
export type SubmitRegistrationResult = {
  id: string
}

/**
 * RAW public payload — never trusted, fully validated by submitRegistrationSchema.
 * Wider than the schema's output type on purpose (enums arrive as arbitrary strings,
 * media as CSV string, honeypot `website` is stripped by Zod but checked pre-parse).
 */
export interface SubmitRegistrationPayload {
  full_name: string
  email: string
  // null-tolerant: the client zodResolver normalizes empty enums to absent/NULL values
  // before the action; the server schema re-validates everything anyway.
  contact_type?: string | null
  gender?: string | null
  group_age?: string | null
  occupation?: string | null
  local_hour?: string | null
  media_contacted?: string | string[] | null
  followed_by_id?: string | null
  country_id?: string | null
  contacted_by_id?: string | null
  first_activity_date?: string | null
  social?: SocialFormEntry[] | null
  turnstileToken: string
  website?: string
}

export async function submitRegistration(
  payload: SubmitRegistrationPayload,
  requestHeaders: Headers
): Promise<ActionResult<SubmitRegistrationResult>> {
  // 1. Rate limit — keyed by the TRUSTED client IP when a proxy vouches for it
  // (TRUSTED_PROXY_HOPS >= 1). On direct connections ip is null (XFF is forgeable on direct connections)
  // and the bucket falls back to the anonymous reg_bucket cookie, or a looser shared
  // no-ip bucket with a short window (never a global hour-long choke point).
  const { ip, userAgent } = extractRequestContext(requestHeaders)
  const regBucket = regBucketFromCookieHeader(requestHeaders.get('cookie'))
  const hasTrustedIp = ip !== null
  const allowed = await rateLimitService.checkLimit(
    registrationBucketKey(ip, regBucket),
    hasTrustedIp ? REGISTRATION_RATE_LIMIT.max : REGISTRATION_NO_IP_RATE_LIMIT.max,
    hasTrustedIp ? REGISTRATION_RATE_LIMIT.windowMs : REGISTRATION_NO_IP_RATE_LIMIT.windowMs
  )
  if (!allowed) {
    return {
      success: false,
      error: {
        code: ErrorCode.RATE_LIMIT_EXCEEDED,
        message: 'Too many registrations from this address. Try again later.',
      },
    }
  }

  // 2. Honeypot — bots fill it; rejected before any DB access.
  if (typeof payload.website === 'string' && payload.website.trim() !== '') {
    return {
      success: false,
      error: { code: ErrorCode.BOT_DETECTED, message: 'Validation failed.' },
    }
  }

  const parsed = submitRegistrationSchema.safeParse(payload)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      success: false,
      error: {
        code: ErrorCode.VALIDATION_ERROR,
        message: first?.message ?? 'Invalid input data',
        field: first ? first.path.join('.') : undefined,
      },
    }
  }
  const data = parsed.data

  // 4. Turnstile verification, server-side. The token is never stored or logged.
  const human = await verifyTurnstile(data.turnstileToken, ip)
  if (!human) {
    return {
      success: false,
      error: {
        code: ErrorCode.BOT_DETECTED,
        message: 'Security check failed. Please try again.',
        field: 'turnstileToken',
      },
    }
  }

  // 5. Public reference guard: contacted_by_id must point at an ACTIVE, non-deleted
  // user. The FK alone would accept suspended/inactive/soft-deleted ids — a forged
  // payload must not be able to reference them (nor probe them: same generic error).
  if (data.contacted_by_id) {
    const validContact = await userRepository.isActiveCollaborator(data.contacted_by_id)
    if (!validContact) {
      return {
        success: false,
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message: 'The selected contact is not available.',
          field: 'contacted_by_id',
        },
      }
    }
  }

  // 5b. Public social guard: every submitted platform must be an ACTIVE catalog
  // name (schema already dropped blank handles + deduped). Forged/deactivated
  // platforms are rejected with a generic field error — never stored.
  if (data.social?.length) {
    const active = await settingsRepository.listActiveSocialNetworks()
    const allowed = new Set(active.map((n) => n.name))
    if (data.social.some((entry) => !allowed.has(entry.platform))) {
      return {
        success: false,
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message: 'One of the selected social networks is not available.',
          field: 'social',
        },
      }
    }
  }

  // Email-enumeration guard : a duplicate pending email
  // gets the SAME generic success shape as a fresh submission — the response must not
  // reveal whether an address is already awaiting review. No second row is created.
  const pendingDuplicate = await pendingRegistrationRepository.findPendingByEmail(data.email)
  if (pendingDuplicate) {
    return { success: true, data: { id: pendingDuplicate.id } }
  }

  try {
    const created = await pendingRegistrationRepository.create(
      {
        full_name: data.full_name,
        email: data.email,
        followed_by_id: data.followed_by_id,
        country_id: data.country_id,
        local_hour: data.local_hour,
        media_contacted: data.media_contacted,
        social: data.social?.length ? data.social : undefined,
        first_activity_date: data.first_activity_date,
        contacted_by_id: data.contacted_by_id,
        gender: data.gender,
        group_age: data.group_age,
        occupation: data.occupation,
        contact_type: data.contact_type,
        // role_id is NEVER taken from the public payload (privilege-escalation guard);
        // omitted → the DB column stays NULL and approval assigns the Read role.
        ip_address: ip,
        user_agent: userAgent,
      },
      { userId: null, ip, userAgent }
    )

    return { success: true, data: { id: created.id } }
  } catch (error) {
    // Race backstop: concurrent submissions of the same email are decided by
    // uniq_pending_registrations_pending_email (ER_DUP_ENTRY → AlreadyExistsError).
    // Same generic-success semantics as the pre-check (no enumeration oracle).
    if (error instanceof AlreadyExistsError) {
      const existing = await pendingRegistrationRepository.findPendingByEmail(data.email)
      if (existing) return { success: true, data: { id: existing.id } }
    }
    throw error
  }
}
