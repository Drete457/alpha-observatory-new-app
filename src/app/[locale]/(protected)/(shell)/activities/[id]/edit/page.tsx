import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { Link, redirect } from '@/i18n/navigation'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { ArrowLeft } from 'lucide-react'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import {
  getActivityDetail,
  getActivityFormOptions,
} from '@/features/activities/services/activity.service'
import { ActivityForm } from '@/features/activities/components/activity-form'
import { dtoToActivityFormValues } from '@/features/activities/lib/display'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string; id: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'activities' })
  return { title: t('edit.meta_title') }
}

export default async function EditActivityPage({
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
  if (!session.permissions.includes('activities.write')) {
    redirect({ href: `/activities/${id}`, locale })
    return null
  }

  const [detailResult, optionsResult] = await Promise.all([
    getActivityDetail(id),
    getActivityFormOptions(),
  ])
  if (!detailResult.success) {
    if (detailResult.error.code === 'NOT_FOUND') {
      notFound()
      return null
    }
    throw new Error(`activities/[id]/edit load failed: ${detailResult.error.code}`)
  }
  if (!optionsResult.success) {
    throw new Error(`activities/[id]/edit options failed: ${optionsResult.error.code}`)
  }

  const t = await getTranslations('activities')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href={`/activities/${id}`}
          className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('detail.back')}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t('edit.title')}</h1>
      </div>

      <Card className="max-w-3xl">
        <CardHeader className="sr-only">{t('edit.title')}</CardHeader>
        <CardContent>
          <ActivityForm
            mode="edit"
            activityId={id}
            options={optionsResult.data}
            initialValues={dtoToActivityFormValues(detailResult.data)}
          />
        </CardContent>
      </Card>
    </div>
  )
}
