import { connection } from 'next/server'
import type { Metadata } from 'next'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { RegistrationForm } from '@/features/registration/components/RegistrationForm'
import { settingsRepository } from '@/server/repositories/settings.repository'

// Request-time render (no instant PPR shell): keeps inline-script/CSP-nonce parity —
// see file header. Recommended fix by Next for `connection()` under cacheComponents.
export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'registration' })
  return { title: t('meta_title') }
}

export default async function RegistrationPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  await connection() // force request-time render for CSP nonce parity (see file header)
  // The anonymous reg_bucket rate-limit cookie is issued by src/proxy.ts (middleware
  // can set cookies; Server Components cannot under cacheComponents).
  const { locale } = await params
  setRequestLocale(locale)
  const t = await getTranslations('registration')

  // ACTIVE catalog names only — no ids/admin metadata reach the anonymous page.
  // Empty list → the social field is not rendered at all (product rule).
  const socialNetworks = (await settingsRepository.listActiveSocialNetworks()).map((n) => n.name)

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-xl">
        <CardHeader>
          <CardTitle className="text-xl font-semibold tracking-tight">{t('title')}</CardTitle>
          <CardDescription>{t('description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <RegistrationForm socialNetworks={socialNetworks} />
        </CardContent>
      </Card>
    </main>
  )
}
