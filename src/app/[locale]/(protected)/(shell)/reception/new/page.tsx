import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { Link, redirect } from '@/i18n/navigation'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { ArrowLeft } from 'lucide-react'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getReceptionFormOptions } from '@/features/reception/services/reception.service'
import { ReceptionForm } from '@/features/reception/components/reception-form'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'reception' })
  return { title: t('new.meta_title') }
}

export default async function NewReceptionPage({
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
  if (!session.permissions.includes('reception.write')) {
    redirect({ href: '/reception', locale })
    return null
  }

  const optionsResult = await getReceptionFormOptions()
  if (!optionsResult.success) {
    throw new Error(`reception/new options failed: ${optionsResult.error.code}`)
  }

  const t = await getTranslations('reception')

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/reception"
          className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back_to_list')}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t('new.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('new.description')}</p>
      </div>

      <Card className="max-w-3xl">
        <CardHeader className="sr-only">{t('new.title')}</CardHeader>
        <CardContent>
          <ReceptionForm options={optionsResult.data} />
        </CardContent>
      </Card>
    </div>
  )
}
