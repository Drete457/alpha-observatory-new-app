import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { Link, redirect } from '@/i18n/navigation'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { ArrowLeft } from 'lucide-react'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getActivityFormOptions } from '@/features/activities/services/activity.service'
import { ActivityForm } from '@/features/activities/components/activity-form'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'activities' })
  return { title: t('new.meta_title') }
}

export default async function NewActivityPage({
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
  if (!session.permissions.includes('activities.write')) {
    redirect({ href: '/activities', locale })
    return null
  }

  const optionsResult = await getActivityFormOptions()
  if (!optionsResult.success) {
    throw new Error(`activities/new options failed: ${optionsResult.error.code}`)
  }

  const t = await getTranslations('activities')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/activities"
          className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back_to_list')}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t('new.title')}</h1>
      </div>

      <Card className="max-w-3xl">
        <CardHeader className="sr-only">{t('new.title')}</CardHeader>
        <CardContent>
          <ActivityForm mode="create" options={optionsResult.data} />
        </CardContent>
      </Card>
    </div>
  )
}
