import { setRequestLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'

/**
 * Locale home: pure entry-point redirect to the login page. No session read here —
 * the proxy owns all status routing (active sessions hitting /login are bounced to
 * /dashboard, non-active ones to their tier-2 landing pages). Keeping this page free
 * of dynamic IO lets it stay a cheap redirect under cacheComponents.
 */
export default async function LocaleHomePage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)
  redirect({ href: '/login', locale })
}
