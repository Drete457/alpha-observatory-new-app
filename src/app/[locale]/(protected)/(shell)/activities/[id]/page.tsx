import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import {
  getActivityDetail,
  getActivityFormOptions,
  listParticipants,
} from '@/features/activities/services/activity.service'
import { ActivityCard } from '@/features/activities/components/activity-card'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string; id: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'activities' })
  return { title: t('detail.meta_title') }
}

export default async function ActivityDetailPage({
  params,
}: Readonly<{
  params: Promise<{ locale: string; id: string }>
}>) {
  const { locale, id } = await params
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

  const [detailResult, participantsResult, optionsResult] = await Promise.all([
    getActivityDetail(id),
    listParticipants(id),
    getActivityFormOptions(),
  ])
  if (!detailResult.success) {
    if (detailResult.error.code === 'NOT_FOUND') {
      notFound()
      return null
    }
    throw new Error(`activities/[id] load failed: ${detailResult.error.code}`)
  }
  if (!participantsResult.success) {
    throw new Error(`activities/[id] roster failed: ${participantsResult.error.code}`)
  }
  if (!optionsResult.success) {
    throw new Error(`activities/[id] options failed: ${optionsResult.error.code}`)
  }

  return (
    <ActivityCard
      activity={detailResult.data}
      participants={participantsResult.data}
      userOptions={optionsResult.data.users}
      canWrite={session.permissions.includes('activities.write')}
      canDelete={session.permissions.includes('activities.delete')}
    />
  )
}
