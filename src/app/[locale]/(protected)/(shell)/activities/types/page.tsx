import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { ActivityTypesManager } from '@/features/activities/components/activity-types-manager'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'activities' })
  return { title: t('types.meta_title') }
}

export default async function ActivityTypesPage({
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
  if (!session.permissions.includes('activities.read')) {
    redirect({ href: '/dashboard', locale })
    return null
  }

  const t = await getTranslations('activities')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('types.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('types.description')}</p>
      </div>

      <ActivityTypesManager canManage={session.permissions.includes('settings.manage')} />
    </div>
  )
}
