import { routing } from '@/i18n/routing'

export type RouteTier = 1 | 2 | 3
export type AccountStatus = 'active' | 'inactive' | 'suspended'

export type GuardDecision =
  | { kind: 'pass' }
  | { kind: 'redirect'; to: string }
  | { kind: 'clear-session-and-redirect'; to: string }

const TIER_1_PATHS = new Set(['/', '/login', '/registration', '/registration/success'])
const TIER_2_PATHS = new Set(['/pending-approval', '/suspended'])

export const SESSION_COOKIE_NAMES = ['authjs.session-token', '__Secure-authjs.session-token']

/** '/en/users' → { locale: 'en', path: '/users' }. Unknown/absent prefix → locale null. */
export function splitLocale(pathname: string): { locale: string | null; path: string } {
  const segments = pathname.split('/')
  const candidate = segments[1]
  if (candidate && (routing.locales as readonly string[]).includes(candidate)) {
    const rest = '/' + segments.slice(2).join('/')
    return { locale: candidate, path: rest === '/' ? '/' : rest.replace(/\/$/, '') }
  }
  // Unprefixed path: the next-intl middleware will redirect/404 it — pass through.
  return { locale: null, path: pathname }
}

export function classify(path: string): RouteTier {
  if (TIER_1_PATHS.has(path)) return 1
  if (TIER_2_PATHS.has(path)) return 2
  return 3
}

export function statusLanding(status: AccountStatus): string {
  switch (status) {
    case 'active':
      return '/dashboard'
    case 'inactive':
      return '/pending-approval'
    case 'suspended':
      return '/suspended'
  }
}

export interface GuardInput {
  /** Full pathname INCLUDING the locale prefix, as seen by the middleware. */
  pathname: string
  hasSession: boolean
  status: AccountStatus | null
  /** Locale used to build redirect targets; falls back to routing.defaultLocale. */
  defaultLocale?: string
}

export function decideGuard(input: GuardInput): GuardDecision {
  const { locale, path } = splitLocale(input.pathname)
  const effectiveLocale = locale ?? input.defaultLocale ?? routing.defaultLocale
  const prefix = `/${effectiveLocale}`
  const tier = classify(path)

  if (!input.hasSession) {
    if (tier === 1) return { kind: 'pass' }
    return { kind: 'redirect', to: `${prefix}/login` }
  }

  if (input.status === null) {
    return { kind: 'clear-session-and-redirect', to: `${prefix}/login` }
  }

  if (input.status === 'active') {
    // Tier-2 pages and the login page are meaningless for active users → dashboard.
    if (tier === 2 || path === '/login') {
      return { kind: 'redirect', to: `${prefix}${statusLanding('active')}` }
    }
    return { kind: 'pass' }
  }

  const landing = statusLanding(input.status)
  if (path === landing && tier === 2) return { kind: 'pass' }
  return { kind: 'redirect', to: `${prefix}${landing}` }
}
