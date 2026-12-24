import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { Link, redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { AccessTokenManager } from '@/features/administration/components/access-token-manager'
import { CountryManager } from '@/features/administration/components/country-manager'
import { SocialNetworkManager } from '@/features/administration/components/social-network-manager'
import { ArrowLeft } from 'lucide-react'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'administration' })
  return { title: t('settings.meta_title') }
}

export default async function AdministrationSettingsPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)
  await connection()

  const session = await resolvePermissions({ requireActive: true })
  if (!session) {
    redirect({ href: '/login', locale })
    return null
  }
  if (!session.permissions.includes('settings.manage')) {
    redirect({ href: '/dashboard', locale })
    return null
  }

  const t = await getTranslations('administration')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/administration"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back_to_administration')}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">{t('settings.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('settings.description')}</p>
      </div>

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-medium">{t('tokens.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('tokens.description')}</p>
        <AccessTokenManager />
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-medium">{t('countries.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('countries.description')}</p>
        <CountryManager />
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-medium">{t('social_networks.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('social_networks.description')}</p>
        <SocialNetworkManager />
      </section>
    </div>
  )
}
