/**
 * Auth.js v5 — Google OAuth only, JWT sessions. Security invariants:
 *  - The jwt callback re-reads the user row (PK, deleted_at IS NULL) on EVERY session
 *    check; a missing row returns null → the session cookie is cleared. Status/role/
 *    permissions claims are display-only; enforcement re-reads the DB (proxy + RBAC).
 *  - First login without a users row auto-provisions `inactive` + least-privilege `Read`
 *    in ONE transaction; unverified OAuth emails and soft-deleted emails are denied.
 *  - `login`/`logout` audit rows are written here (no table mutation exists to trigger).
 */
import { headers as nextHeaders } from 'next/headers'
import NextAuth, { type Account, type NextAuthConfig } from 'next-auth'
import Google from 'next-auth/providers/google'
import {
  displayNameFromProfile,
  extractRequestContext,
  isProfileEmailVerified,
  normalizeEmail,
} from './utils'
import {
  findUserByEmailIncludingDeleted,
  getPermissionKeysByRoleId,
  getReadRoleId,
  getSessionClaimsForUser,
  hasAccountLinkage,
  linkAccount,
  provisionInactiveUser,
  writeAuthAuditRow,
  type AccountLinkage,
} from './queries'
import { rateLimitService } from '@/server/services/rate-limit.service'
import { logger } from '@/lib/logger'

// 7 days — shorter than the old 30; sliding refresh keeps active
// users logged in, stolen cookies die sooner, and session_version allows instant
// server-side revocation regardless of maxAge).
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60

async function requestHeaders(): Promise<Headers> {
  try {
    return await nextHeaders()
  } catch {
    return new Headers()
  }
}

function buildAccountLinkage(account: Account | null | undefined): AccountLinkage | null {
  if (!account?.providerAccountId) return null
  // @auth/core 0.41 Account: provider is a plain string; token fields come from
  // oauth4webapi's TokenEndpointResponse (all optional). session_state is not declared
  // by the type but OIDC providers may include it — read defensively.
  const extra = account as { session_state?: string }
  return {
    provider: account.provider || 'google',
    provider_account_id: account.providerAccountId,
    type: account.type ?? 'oauth',
    access_token: account.access_token ?? null,
    refresh_token: account.refresh_token ?? null,
    expires_at: account.expires_at ?? null,
    token_type: account.token_type ?? null,
    scope: account.scope ?? null,
    id_token: (account as { id_token?: string }).id_token ?? null,
    session_state: extra.session_state ?? null,
  }
}

export const authConfig: NextAuthConfig = {
  providers: [
    Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
    }),
  ],
  pages: {
    signIn: '/login',
  },
  session: {
    strategy: 'jwt',
    maxAge: SESSION_MAX_AGE_SECONDS,
  },
  // Local dev behind http://localhost — AUTH_TRUST_HOST=true in .env also covers this;
  // explicit here so the config never depends on ambient env ordering.
  trustHost: true,
  callbacks: {
    async signIn({ account, profile }) {
      const email = normalizeEmail(profile?.email)
      if (!email) return false
      if (!isProfileEmailVerified(profile?.email_verified)) return false

      const linkage = buildAccountLinkage(account)
      if (!linkage) return false

      const existing = await findUserByEmailIncludingDeleted(email)
      const { ip, userAgent } = extractRequestContext(await requestHeaders())

      if (existing) {
        if (existing.deleted_at) {
          logger.warn('[auth] denied sign-in for soft-deleted email')
          return false
        }
        if (
          !(await hasAccountLinkage(linkage.provider, linkage.provider_account_id, existing.id))
        ) {
          await linkAccount(existing.id, linkage)
        }
        await writeAuthAuditRow({
          action: 'login',
          userId: existing.id,
          ip,
          userAgent,
          extra: { provider: linkage.provider },
        })
        return true
      }

      const roleId = await getReadRoleId()
      if (!roleId) {
        logger.error('[auth] cannot provision: seeded "Read" role missing (run pnpm db:seed)')
        return false
      }
      // Provisioning throttle: each first-login creates a users
      // row + audit row. Per-IP when a trusted proxy vouches for it; a looser GLOBAL
      // hourly cap otherwise (Google-verified accounts make abuse expensive already).
      const provisionAllowed = await rateLimitService.checkLimit(
        ip ? `provision:${ip}` : 'provision:no-ip',
        ip ? 10 : 60,
        60 * 60 * 1000
      )
      if (!provisionAllowed) {
        logger.warn('[auth] provisioning throttle exceeded — sign-in denied')
        return false
      }
      await provisionInactiveUser({
        email,
        fullName: displayNameFromProfile(profile?.name ?? null, email),
        image: typeof profile?.picture === 'string' ? profile.picture.slice(0, 2048) : null,
        roleId,
        ip,
        userAgent,
        account: linkage,
      })
      return true
    },

    async jwt({ token }) {
      let userId = token.id as string | undefined
      // Fresh login = no version stamped yet (tokens minted by signIn carry no id).
      const isFreshLogin = typeof token.session_version !== 'number'

      if (!userId) {
        const email = normalizeEmail(token.email)
        if (!email) return null
        const byEmail = await findUserByEmailIncludingDeleted(email)
        if (!byEmail || byEmail.deleted_at) return null
        userId = byEmail.id
      }

      const claims = await getSessionClaimsForUser(userId)
      if (!claims) {
        // Row deleted after the token was issued — destroy the session immediately.
        return null
      }

      // Server-side revocation: the version is stamped at login
      // and compared against the fresh DB value on EVERY refresh. "Sign out everywhere"
      // increments users.session_version → every older cookie fails here.
      if (isFreshLogin) {
        token.session_version = claims.session_version
      } else if (token.session_version !== claims.session_version) {
        return null
      }

      token.id = claims.id
      token.email = claims.email
      token.name = claims.full_name
      token.picture = claims.image
      token.full_name = claims.full_name
      token.status = claims.status
      token.role_id = claims.role_id
      token.permissions = await getPermissionKeysByRoleId(claims.role_id)
      return token
    },

    session({ session, token }) {
      if (session.user) {
        session.user.id = (token.id as string) ?? (token.sub as string) ?? ''
        session.user.email = (token.email as string) ?? ''
        session.user.full_name = (token.full_name as string) ?? ''
        session.user.role_id = (token.role_id as string) ?? ''
        session.user.status = (token.status as 'active' | 'inactive' | 'suspended') ?? 'inactive'
        session.user.permissions = (token.permissions as string[]) ?? []
        session.user.name = (token.name as string) ?? undefined
        session.user.image = (token.picture as string) ?? undefined
      }
      return session
    },
  },
  events: {
    async signOut(message) {
      const token = 'token' in message ? message.token : undefined
      const userId = (token?.id as string | undefined) ?? (token?.sub as string | undefined)
      if (!userId) return
      const { ip, userAgent } = extractRequestContext(await requestHeaders())
      await writeAuthAuditRow({
        action: 'logout',
        userId,
        ip,
        userAgent,
        extra: { provider: 'google' },
      })
    },
  },
  debug: false,
}

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig)
