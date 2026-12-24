import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import {
  getActivityFormOptions,
  listActivities,
} from '@/features/activities/services/activity.service'
import { ActivitiesView } from '@/features/activities/components/activities-view'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'activities' })
  return { title: t('meta_title') }
}

export default async function ActivitiesPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string }>
}>) {
  const { locale } = await params
  setRequestLocale(locale)
  // Request-time render before cookie/crypto/DB access (Next 16 cacheComponents).
  await connection()

  const session = await resolvePermissions({ requireActive: true })
  if (!session) {
    redirect({ href: '/login', locale })
    return null
  }
  if (!session.permissions.includes('activities.read')) {
    // Deep-link without the key (proxy passes tier 3 on session alone): bounce home.
    redirect({ href: '/dashboard', locale })
    return null
  }

  const [pageResult, optionsResult] = await Promise.all([
    listActivities({}, {}),
    getActivityFormOptions(),
  ])
  // Should be unreachable after the explicit activities.read check — surface via the
  // locale error boundary (digest logged server-side, no leak to the client).
  if (!pageResult.success) {
    throw new Error(`activities page load failed: ${pageResult.error.code}`)
  }
  if (!optionsResult.success) {
    throw new Error(`activities page options failed: ${optionsResult.error.code}`)
  }

  const t = await getTranslations('activities')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      <ActivitiesView
        initialPage={pageResult.data}
        typeOptions={optionsResult.data.activityTypes}
        canWrite={session.permissions.includes('activities.write')}
        canDelete={session.permissions.includes('activities.delete')}
        canManageTypes={session.permissions.includes('settings.manage')}
        locale={locale}
      />
    </div>
  )
}
