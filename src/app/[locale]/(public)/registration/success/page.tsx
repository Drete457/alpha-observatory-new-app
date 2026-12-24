import { connection } from 'next/server'
import type { Metadata } from 'next'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { CheckCircle2 } from 'lucide-react'
import { Link } from '@/i18n/navigation'

// Request-time render (no instant PPR shell): CSP nonce parity — see file header.
export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'registration' })
  return { title: t('success.meta_title') }
}

export default async function RegistrationSuccessPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  await connection() // force request-time render for CSP nonce parity (see file header)
  const { locale } = await params
  setRequestLocale(locale)
  const t = await getTranslations('registration')

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 text-center text-card-foreground shadow-sm">
        <CheckCircle2 className="mx-auto size-10 text-emerald-600" aria-hidden="true" />
        <h1 className="mt-4 text-xl font-semibold tracking-tight">{t('success.title')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('success.description')}</p>
        <div className="mt-6 border-t pt-4 text-sm">
          <Link href="/" className="text-primary underline-offset-4 hover:underline">
            {t('success.back_home')}
          </Link>
        </div>
      </div>
    </main>
  )
}
