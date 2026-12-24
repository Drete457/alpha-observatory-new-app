import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { redirect } from '@/i18n/navigation'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getUserDetail } from '@/features/users/services/user.service'
import { UserCard } from '@/features/users/components/user-card'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string; id: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'users' })
  return { title: t('detail.meta_title') }
}

export default async function UserDetailPage({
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
  if (!session.permissions.includes('users.read')) {
    redirect({ href: '/dashboard', locale })
    return null
  }

  const result = await getUserDetail(id)
  if (!result.success) {
    if (result.error.code === 'NOT_FOUND') {
      notFound()
      return null
    }
    throw new Error(`users/[id] load failed: ${result.error.code}`)
  }

  return (
    <UserCard
      user={result.data}
      canWrite={session.permissions.includes('users.write')}
      canDelete={session.permissions.includes('users.delete')}
    />
  )
}
