'use server'

import { headers } from 'next/headers'
import { hasLocale } from 'next-intl'
import { routing } from '@/i18n/routing'
import { signIn, signOut } from './config'

function resolveLocale(raw: FormDataEntryValue | null): string {
  return typeof raw === 'string' && hasLocale(routing.locales, raw) ? raw : routing.defaultLocale
}

/**
 * Redirect base for auth actions. SECURITY: when AUTH_URL / NEXT_PUBLIC_APP_URL is
 * configured it is the ONLY trusted origin — request headers (Origin, Host,
 * X-Forwarded-Host) are client/proxy influenced and must never override the canonical
 * deployment origin (open-redirect hardening). Without a canonical config (local dev)
 * we fall back to the request Origin/Host, then to a RELATIVE path (never an
 * empty-origin absolute URL, which browsers resolve to chrome-error://).
 */
async function redirectBase(): Promise<string> {
  const canonical = process.env.AUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL
  if (canonical) return canonical.replace(/\/$/, '')
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host')
  const fromHeaders = host ? `${h.get('x-forwarded-proto') ?? 'http'}://${host}` : null
  return h.get('origin') ?? fromHeaders ?? ''
}

export async function startGoogleSignIn(formData: FormData): Promise<void> {
  const base = await redirectBase()
  const locale = resolveLocale(formData.get('locale'))
  await signIn('google', { redirectTo: `${base}/${locale}/dashboard` })
}

/** POST from the AppShell user menu / status pages — ends the session + logout audit row. */
export async function signOutAction(formData: FormData): Promise<void> {
  const base = await redirectBase()
  const locale = resolveLocale(formData.get('locale'))
  await signOut({ redirectTo: `${base}/${locale}/login` })
}
