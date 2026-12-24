import { describe, expect, it } from 'vitest'
import { classify, decideGuard, splitLocale, statusLanding } from '@/server/auth/route-guard'

describe('splitLocale', () => {
  it('extracts known locale prefixes and returns the locale-less path', () => {
    expect(splitLocale('/en')).toEqual({ locale: 'en', path: '/' })
    expect(splitLocale('/it/users')).toEqual({ locale: 'it', path: '/users' })
    expect(splitLocale('/es/pending-approval')).toEqual({ locale: 'es', path: '/pending-approval' })
  })

  it('passes unknown prefixes through with locale null (intl middleware owns them)', () => {
    expect(splitLocale('/de/users')).toEqual({ locale: null, path: '/de/users' })
    expect(splitLocale('/dashboard')).toEqual({ locale: null, path: '/dashboard' })
  })
})

describe('classify (§3.2 tiers)', () => {
  it('tier 1 — public', () => {
    expect(classify('/')).toBe(1)
    expect(classify('/login')).toBe(1)
    expect(classify('/registration')).toBe(1)
    expect(classify('/registration/success')).toBe(1)
  })

  it('tier 2 — account-state landing pages', () => {
    expect(classify('/pending-approval')).toBe(2)
    expect(classify('/suspended')).toBe(2)
  })

  it('tier 3 — everything else (modules)', () => {
    expect(classify('/dashboard')).toBe(3)
    expect(classify('/users')).toBe(3)
    expect(classify('/logs')).toBe(3)
    expect(classify('/(protected)')).toBe(3)
  })
})

describe('statusLanding (§3.5)', () => {
  it('each status has exactly one landing route', () => {
    expect(statusLanding('active')).toBe('/dashboard')
    expect(statusLanding('inactive')).toBe('/pending-approval')
    expect(statusLanding('suspended')).toBe('/suspended')
  })
})

describe('decideGuard — full §3.5 routing table', () => {
  it('no session: tier 1 passes', () => {
    expect(decideGuard({ pathname: '/en/registration', hasSession: false, status: null })).toEqual({
      kind: 'pass',
    })
    expect(decideGuard({ pathname: '/en/login', hasSession: false, status: null })).toEqual({
      kind: 'pass',
    })
  })

  it('no session: tier 2 and tier 3 redirect to /{locale}/login', () => {
    expect(
      decideGuard({ pathname: '/it/pending-approval', hasSession: false, status: null })
    ).toEqual({ kind: 'redirect', to: '/it/login' })
    expect(decideGuard({ pathname: '/en/users', hasSession: false, status: null })).toEqual({
      kind: 'redirect',
      to: '/en/login',
    })
  })

  it('session but DB row missing/soft-deleted → clear cookie + login (§3.5 last bullet)', () => {
    expect(decideGuard({ pathname: '/es/dashboard', hasSession: true, status: null })).toEqual({
      kind: 'clear-session-and-redirect',
      to: '/es/login',
    })
  })

  it('active: tier 3 passes everywhere', () => {
    expect(decideGuard({ pathname: '/en/dashboard', hasSession: true, status: 'active' })).toEqual({
      kind: 'pass',
    })
    expect(decideGuard({ pathname: '/en/users', hasSession: true, status: 'active' })).toEqual({
      kind: 'pass',
    })
    expect(
      decideGuard({ pathname: '/en/registration', hasSession: true, status: 'active' })
    ).toEqual({ kind: 'pass' })
  })

  it('active: tier-2 pages and /login bounce to the dashboard', () => {
    expect(
      decideGuard({ pathname: '/en/pending-approval', hasSession: true, status: 'active' })
    ).toEqual({ kind: 'redirect', to: '/en/dashboard' })
    expect(decideGuard({ pathname: '/it/suspended', hasSession: true, status: 'active' })).toEqual({
      kind: 'redirect',
      to: '/it/dashboard',
    })
    expect(decideGuard({ pathname: '/en/login', hasSession: true, status: 'active' })).toEqual({
      kind: 'redirect',
      to: '/en/dashboard',
    })
  })

  it('inactive: only pending-approval allowed; everything else redirects there (cookie kept)', () => {
    expect(
      decideGuard({ pathname: '/en/pending-approval', hasSession: true, status: 'inactive' })
    ).toEqual({ kind: 'pass' })
    // Loop protection: the landing route never redirects into itself.
    expect(
      decideGuard({ pathname: '/en/dashboard', hasSession: true, status: 'inactive' })
    ).toEqual({ kind: 'redirect', to: '/en/pending-approval' })
    expect(decideGuard({ pathname: '/it/users', hasSession: true, status: 'inactive' })).toEqual({
      kind: 'redirect',
      to: '/it/pending-approval',
    })
    expect(
      decideGuard({ pathname: '/en/suspended', hasSession: true, status: 'inactive' })
    ).toEqual({ kind: 'redirect', to: '/en/pending-approval' })
  })

  it('suspended: only /suspended allowed; everything else redirects there', () => {
    expect(
      decideGuard({ pathname: '/en/suspended', hasSession: true, status: 'suspended' })
    ).toEqual({ kind: 'pass' })
    expect(
      decideGuard({ pathname: '/en/dashboard', hasSession: true, status: 'suspended' })
    ).toEqual({ kind: 'redirect', to: '/en/suspended' })
    expect(
      decideGuard({ pathname: '/es/pending-approval', hasSession: true, status: 'suspended' })
    ).toEqual({ kind: 'redirect', to: '/es/suspended' })
    expect(decideGuard({ pathname: '/en/login', hasSession: true, status: 'suspended' })).toEqual({
      kind: 'redirect',
      to: '/en/suspended',
    })
  })

  it('redirect targets preserve the requested locale; unknown prefixes use the default', () => {
    expect(decideGuard({ pathname: '/it/users', hasSession: false, status: null })).toEqual({
      kind: 'redirect',
      to: '/it/login',
    })
    // no locale in path yet (pre-intl-middleware view) → defaultLocale
    expect(decideGuard({ pathname: '/users', hasSession: false, status: null })).toEqual({
      kind: 'redirect',
      to: '/en/login',
    })
  })
})
