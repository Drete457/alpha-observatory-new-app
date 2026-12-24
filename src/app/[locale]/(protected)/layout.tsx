import { connection } from 'next/server'
import { setRequestLocale } from 'next-intl/server'
import { auth } from '@/server/auth/config'
import { redirect } from '@/i18n/navigation'

// cacheComponents: every route in this group reads the session cookie (auth()) → opt the
// whole (protected) subtree into blocking dynamic rendering (Next 16 `instant = false`).
// Segment configs are per-file, so (shell)/layout.tsx and the tier-2 pages repeat it.
export const instant = false

export default async function ProtectedLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)

  // Defer to request time BEFORE any cookie/crypto work: the dev PPR pass otherwise
  // prerenders into auth()'s unstable crypto.getRandomValues() (blocking-prerender-crypto).
  await connection()

  const session = await auth()
  if (!session?.user?.id) {
    redirect({ href: '/login', locale })
  }

  return <>{children}</>
}
