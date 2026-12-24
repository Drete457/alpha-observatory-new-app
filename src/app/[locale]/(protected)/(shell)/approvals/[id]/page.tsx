import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getPendingDetail } from '@/features/approvals/services/approval.service'
import { PendingRecordCard } from '@/features/approvals/components/pending-record-card'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string; id: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'approvals' })
  return { title: t('detail.meta_title') }
}

export default async function ApprovalDetailPage({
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
  if (!session.permissions.includes('approvals.review')) {
    redirect({ href: '/dashboard', locale })
    return null
  }

  const result = await getPendingDetail(id)
  if (!result.success) {
    if (result.error.code === 'NOT_FOUND') {
      notFound()
      return null
    }
    throw new Error(`approvals/[id] load failed: ${result.error.code}`)
  }

  return (
    <PendingRecordCard
      registration={result.data}
      canApprove={session.permissions.includes('approvals.approve')}
      canReject={session.permissions.includes('approvals.reject')}
    />
  )
}
