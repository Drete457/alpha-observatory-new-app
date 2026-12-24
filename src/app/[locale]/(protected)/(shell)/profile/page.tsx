/**
 * The row is ALWAYS the session user — no route param exists to forge.
 */
import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { resolvePermissions } from '@/server/rbac/resolve-permissions'
import { getMyProfile, getProfileFormOptions } from '@/features/profile/services/profile.service'
import { ProfileForm, type ProfileFormValues } from '@/features/profile/components/ProfileForm'
import { RevokeSessionsCard } from '@/features/profile/components/RevokeSessionsCard'
import { formatDate } from '@/features/users/lib/display'

export const instant = false

export async function generateMetadata({
  params,
}: Readonly<{ params: Promise<{ locale: string }> }>) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'profile' })
  return { title: t('meta_title') }
}

export default async function ProfilePage({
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
  if (!session.permissions.includes('profile.self')) {
    // Defensive: every seeded role holds profile.self — a custom role without it bounces.
    redirect({ href: '/dashboard', locale })
    return null
  }

  const [profileResult, optionsResult] = await Promise.all([
    getMyProfile(),
    getProfileFormOptions(),
  ])
  if (!profileResult.success) {
    if (profileResult.error.code === 'NOT_FOUND') {
      // Row vanished mid-request — send to login (session is stale either way).
      redirect({ href: '/login', locale })
      return null
    }
    throw new Error(`profile page load failed: ${profileResult.error.code}`)
  }
  if (!optionsResult.success) {
    throw new Error(`profile page options failed: ${optionsResult.error.code}`)
  }
  const me = profileResult.data

  // Editable-field pre-fill (string-shaped like dtoToFormValues, self subset).
  const initial: ProfileFormValues = {
    full_name: me.full_name,
    country_id: me.country?.id ?? '',
    local_hour: me.local_hour ?? '',
    media_contacted: me.media_contacted.map((m) => m.media_type).join(', '),
    first_activity_date: me.first_activity_date ? me.first_activity_date.slice(0, 10) : '',
    gender: me.gender ?? '',
    group_age: me.group_age ?? '',
    occupation: me.occupation ?? '',
    contact_type: me.contact_type ?? '',
    social: me.social.map((entry) => ({ platform: entry.platform, handle: entry.handle })),
  }

  const [t, tu] = await Promise.all([getTranslations('profile'), getTranslations('users')])
  const readOnly = (label: string, value: React.ReactNode) => (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{value}</dd>
    </div>
  )

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
      </div>

      {/* Read-only identity + organizational summary */}
      <Card className="max-w-3xl">
        <CardHeader>
          <CardTitle className="text-base">{t('readonly.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2">
            {readOnly(t('readonly.email'), me.email)}
            {readOnly(t('readonly.role'), <Badge variant="secondary">{me.role.name}</Badge>)}
            {readOnly(t('readonly.status'), <Badge>{tu(`status.${me.status}`)}</Badge>)}
            {readOnly(t('readonly.followed_by'), me.followed_by?.full_name ?? '—')}
            {readOnly(t('readonly.contacted_by'), me.contacted_by?.full_name ?? '—')}
            {readOnly(t('readonly.created_at'), formatDate(me.created_at, locale) || '—')}
            {readOnly(t('readonly.updated_at'), formatDate(me.updated_at, locale) || '—')}
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">{t('readonly.note')}</p>
        </CardContent>
      </Card>

      <Card className="max-w-3xl">
        <CardHeader className="sr-only">
          <CardTitle>{t('form.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ProfileForm initial={initial} options={optionsResult.data} image={me.image} />
        </CardContent>
      </Card>

      <RevokeSessionsCard />
    </div>
  )
}
