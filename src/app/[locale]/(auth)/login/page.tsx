import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { GoogleLogo } from '@/components/shared/GoogleLogo'
import { startGoogleSignIn } from '@/server/auth/auth-actions'
import { auth } from '@/server/auth/config'
import { redirect } from '@/i18n/navigation'
import { SignOutButton } from '@/components/shared/SignOutButton'

// cacheComponents: this route reads the session cookie (auth()) → opt into blocking
// dynamic rendering (Next 16 `instant = false`), never prerender a user-specific view.
export const instant = false

export default async function LoginPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)

  // Request-time render before auth() reads the session cookie — prevents the dev PPR
  // pass from prerendering into auth()'s unstable crypto.getRandomValues().
  await connection()

  const session = await auth()
  if (session?.user?.status === 'active') {
    redirect({ href: '/dashboard', locale })
  }

  const t = await getTranslations('auth')
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8 text-card-foreground shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight">{t('sign_in_title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('sign_in_description')}</p>
        <form action={startGoogleSignIn} className="mt-6">
          <input type="hidden" name="locale" value={locale} />
          <button
            type="submit"
            className="inline-flex w-full items-center justify-center gap-2 rounded-md border bg-background px-4 py-2 text-sm font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <GoogleLogo />
            {t('continue_google')}
          </button>
        </form>
        {session?.user ? (
          <div className="mt-4 border-t pt-4">
            <p className="mb-2 text-center text-xs text-muted-foreground">
              {t('switch_account_hint')}
            </p>
            <SignOutButton locale={locale} />
          </div>
        ) : null}
        <p className="mt-6 text-center text-xs text-muted-foreground">{t('provisioned_note')}</p>
      </div>
    </main>
  )
}
