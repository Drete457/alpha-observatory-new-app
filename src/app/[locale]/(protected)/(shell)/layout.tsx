import { connection } from 'next/server'
import { setRequestLocale } from 'next-intl/server'
import { auth } from '@/server/auth/config'
import { getSessionUserStatus } from '@/server/auth/queries'
import { roleRepository } from '@/server/repositories/role.repository'
import { redirect } from '@/i18n/navigation'
import { AppShell } from '@/components/layout/AppShell'
import { trackPresence } from '@/features/dashboard/lib/presence-tracker'

// cacheComponents: session + fresh DB reads → blocking dynamic render (explicit here;
// segment configs are file-scoped in Next 16).
export const instant = false

export default async function ShellLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)

  // Request-time render before any cookie/crypto/DB access (see (protected)/layout note).
  await connection()

  // next-intl redirect() throws, but its return type is void — explicit returns keep the
  // TS narrowing sound after every guard.
  const session = await auth()
  if (!session?.user?.id) {
    redirect({ href: '/login', locale })
    return null
  }

  const fresh = await getSessionUserStatus(session.user.id)
  if (!fresh) {
    // Row missing/soft-deleted → session is stale; the proxy clears the cookie on the
    // next round-trip. From here, send the user to login.
    redirect({ href: '/login', locale })
    return null
  }
  if (fresh.status === 'inactive') {
    redirect({ href: '/pending-approval', locale })
    return null
  }
  if (fresh.status === 'suspended') {
    redirect({ href: '/suspended', locale })
    return null
  }

  const allowedKeys = await roleRepository.getPermissionsByRoleId(fresh.role_id)
  // Throttled heartbeat for the admin "who is online" card (best-effort, never blocks).
  await trackPresence(session.user.id)
  const user = session.user

  return (
    <AppShell
      locale={locale}
      allowedKeys={allowedKeys}
      user={{
        name: user.full_name || user.name || '',
        email: user.email,
        image: user.image ?? null,
      }}
    >
      {children}
    </AppShell>
  )
}
