import { randomUUID } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import createMiddleware from 'next-intl/middleware'
import { auth } from '@/server/auth/config'
import { getSessionUserStatus } from '@/server/auth/queries'
import { SESSION_COOKIE_NAMES, decideGuard, type AccountStatus } from '@/server/auth/route-guard'
import { buildCsp, createCspNonce } from '@/server/security/csp'
import { routing } from './i18n/routing'

const isProduction = process.env.NODE_ENV === 'production'

const intlMiddleware = createMiddleware(routing)

type AuthedNextRequest = NextRequest & { auth?: { user?: { id?: string } } }

export default auth(async (req) => {
  const request = req as AuthedNextRequest
  const userId = request.auth?.user?.id
  const hasSession = Boolean(userId)

  let status: AccountStatus | null = null
  if (userId) {
    const fresh = await getSessionUserStatus(userId)
    status = fresh ? fresh.status : null
  }

  const decision = decideGuard({
    pathname: request.nextUrl.pathname,
    hasSession,
    status,
    defaultLocale: routing.defaultLocale,
  })

  if (decision.kind !== 'pass') {
    const response = NextResponse.redirect(new URL(decision.to, request.url))
    if (decision.kind === 'clear-session-and-redirect') {
      for (const name of SESSION_COOKIE_NAMES) {
        response.cookies.delete(name)
      }
    }
    return response
  }

  // CSP nonce: generated per request, NEVER from client input. Setting the forwarded
  // REQUEST header is what lets Next attach the nonce to its inline scripts (see
  // header comment); the RESPONSE header enforces it in the browser. intlMiddleware
  // copies request.headers into its rewrite/next() request headers, so the nonce
  // survives the locale rewrite.
  const nonce = isProduction ? createCspNonce() : null
  if (nonce) {
    request.headers.set('content-security-policy', buildCsp(nonce))
  }

  const response = intlMiddleware(request)
  response.headers.set('content-security-policy', buildCsp(nonce ?? undefined))

  // Anonymous registration rate-limit bucket. Issued HERE
  // (middleware may set cookies; Server Components may not under cacheComponents).
  // NOT an authorization input — only partitions the public limiter when no trusted
  // proxy IP exists, so direct clients never share one strangulable global bucket.
  if (
    /\/registration(?:\/|$)/.test(request.nextUrl.pathname) &&
    !request.cookies.get('reg_bucket')?.value
  ) {
    response.cookies.set('reg_bucket', randomUUID(), {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction && (process.env.AUTH_URL ?? '').startsWith('https'),
      path: '/',
      maxAge: 60 * 60 * 24,
    })
  }
  return response
})

export const config = {
  matcher: '/((?!api|trpc|_next|_vercel|.*\\..*).*)',
}
