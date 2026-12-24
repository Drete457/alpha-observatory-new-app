import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getReceptionDetail } from '@/features/reception/services/reception.service'
import { ReceptionCard } from '@/features/reception/components/reception-card'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string; id: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'reception' })
  return { title: t('detail.meta_title') }
}

export default async function ReceptionDetailPage({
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
  if (!session.permissions.includes('reception.read')) {
    redirect({ href: '/dashboard', locale })
    return null
  }

  const detailResult = await getReceptionDetail(id)
  if (!detailResult.success) {
    if (detailResult.error.code === 'NOT_FOUND') {
      notFound()
      return null
    }
    throw new Error(`reception/[id] load failed: ${detailResult.error.code}`)
  }

  return <ReceptionCard entry={detailResult.data} locale={locale} />
}
