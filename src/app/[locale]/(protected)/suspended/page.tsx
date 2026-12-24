import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { auth } from '@/server/auth/config'
import { getSessionUserStatus } from '@/server/auth/queries'
import { redirect } from '@/i18n/navigation'
import { SignOutButton } from '@/components/shared/SignOutButton'
import { ShieldAlert } from 'lucide-react'

// cacheComponents: reads the session cookie + DB → blocking dynamic render (see group layout).
export const instant = false

export default async function SuspendedPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)

  await connection()

  // next-intl redirect() throws but types as void — explicit returns keep narrowing sound.
  const session = await auth()
  if (!session?.user?.id) {
    redirect({ href: '/login', locale })
    return null
  }
  const fresh = await getSessionUserStatus(session.user.id)
  if (!fresh) {
    redirect({ href: '/login', locale })
    return null
  }
  if (fresh.status === 'active') {
    redirect({ href: '/dashboard', locale })
    return null
  }
  if (fresh.status === 'inactive') {
    redirect({ href: '/pending-approval', locale })
    return null
  }

  const t = await getTranslations('suspended')
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8 text-center text-card-foreground shadow-sm">
        <ShieldAlert className="mx-auto size-10 text-muted-foreground" aria-hidden="true" />
        <h1 className="mt-4 text-xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('description')}</p>
        <div className="mt-6 border-t pt-4">
          <SignOutButton
            locale={locale}
            className="mx-auto inline-flex items-center justify-center rounded-md border px-3 py-1.5 text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </div>
    </main>
  )
}
