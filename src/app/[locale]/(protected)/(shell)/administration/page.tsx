import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { Link, redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Globe, KeyRound, Settings } from 'lucide-react'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'administration' })
  return { title: t('meta_title') }
}

export default async function AdministrationPage({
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
  const canManage = session.permissions.includes('settings.manage')

  const t = await getTranslations('administration')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {canManage ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Settings aria-hidden="true" className="size-5" />
                {t('sections.settings.title')}
              </CardTitle>
              <CardDescription>{t('sections.settings.description')}</CardDescription>
            </CardHeader>
            <CardContent>
              <Link href="/administration/settings" className={buttonVariants()}>
                {t('sections.settings.open')}
              </Link>
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound aria-hidden="true" className="size-5" />
              {t('sections.roles.title')}
            </CardTitle>
            <CardDescription>{t('sections.roles.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/administration/roles"
              className={buttonVariants({ variant: canManage ? 'default' : 'outline' })}
            >
              {t('sections.roles.open')}
            </Link>
          </CardContent>
        </Card>

        {canManage ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Globe aria-hidden="true" className="size-5" />
                {t('sections.countries.title')}
              </CardTitle>
              <CardDescription>{t('sections.countries.description')}</CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                href="/administration/settings"
                className={buttonVariants({ variant: 'outline' })}
              >
                {t('sections.countries.open')}
              </Link>
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  )
}
