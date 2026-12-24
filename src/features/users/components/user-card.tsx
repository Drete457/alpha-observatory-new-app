'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Link, useRouter } from '@/i18n/navigation'
import { Pencil, Trash2 } from 'lucide-react'
import { UserAvatar } from '@/components/shared/UserAvatar'
import type { UserDTO } from '@/types/user'
import { formatDate } from '../lib/display'
import { UserDeleteDialog } from './user-delete-dialog'

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  const t = useTranslations('users')
  const shown = value === null || value === undefined || value === '' ? '—' : value
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="text-sm">{shown}</dd>
      {/* Screen-reader hint for the em-dash placeholder kept simple: aria-hidden decorative */}
      <span className="sr-only">{shown === '—' ? t('detail.not_set') : ''}</span>
    </div>
  )
}

export interface UserCardProps {
  user: UserDTO
  canWrite: boolean
  canDelete: boolean
}

export function UserCard({ user, canWrite, canDelete }: UserCardProps) {
  const t = useTranslations('users')
  const locale = useLocale()
  const router = useRouter()
  const [deleteOpen, setDeleteOpen] = useState(false)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {/* Photo (larger than the table's); decorative — the h1 carries the name. */}
          <UserAvatar image={user.image} name={user.full_name} className="size-14" />
          <h1 className="text-2xl font-semibold tracking-tight">{user.full_name}</h1>
          <Badge variant="secondary">{user.role.name}</Badge>
          <Badge
            variant={
              user.status === 'active'
                ? 'default'
                : user.status === 'suspended'
                  ? 'destructive'
                  : 'secondary'
            }
          >
            {t(`status.${user.status}`)}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          {canWrite ? (
            // Navigation styled as a button → plain anchor (link role, not role=button).
            <Link
              href={`/users/${user.id}/edit`}
              className={buttonVariants({ variant: 'outline' })}
            >
              <Pencil aria-hidden="true" />
              {t('actions.edit')}
            </Link>
          ) : null}
          {canDelete ? (
            <Button
              variant="destructive"
              onClick={() => setDeleteOpen(true)}
              aria-label={t('actions.delete')}
            >
              <Trash2 aria-hidden="true" />
              {t('actions.delete')}
            </Button>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('detail.card_title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t('columns.email')} value={user.email} />
            <Field label={t('detail.followed_by')} value={user.followed_by?.full_name ?? ''} />
            <Field label={t('detail.country')} value={user.country?.name ?? ''} />
            <Field label={t('detail.local_hour')} value={user.local_hour ?? ''} />
            <Field
              label={t('detail.media_contacted')}
              value={
                user.media_contacted.length > 0
                  ? user.media_contacted.map((m) => m.media_type).join(', ')
                  : ''
              }
            />
            <Field
              label={t('detail.social')}
              value={
                user.social.length > 0 ? (
                  <ul className="flex flex-col gap-0.5">
                    {user.social.map((entry) => (
                      <li key={entry.id}>
                        <span className="font-medium">{entry.platform}:</span> {entry.handle}
                      </li>
                    ))}
                  </ul>
                ) : (
                  ''
                )
              }
            />
            <Field
              label={t('detail.first_activity_date')}
              value={formatDate(user.first_activity_date, locale)}
            />
            <Field label={t('detail.contacted_by')} value={user.contacted_by?.full_name ?? ''} />
            <Field
              label={t('detail.gender')}
              value={user.gender ? t(`form.options.gender.${user.gender}`) : ''}
            />
            <Field
              label={t('detail.group_age')}
              value={user.group_age ? t(`form.options.group_age.${user.group_age}`) : ''}
            />
            <Field
              label={t('detail.contact_type')}
              value={user.contact_type ? t(`form.options.contact_type.${user.contact_type}`) : ''}
            />
            <Field label={t('detail.occupation')} value={user.occupation ?? ''} />
            <Field label={t('detail.created_at')} value={formatDate(user.created_at, locale)} />
            <Field label={t('detail.updated_at')} value={formatDate(user.updated_at, locale)} />
          </dl>
        </CardContent>
      </Card>

      <UserDeleteDialog
        user={deleteOpen ? user : null}
        onOpenChange={setDeleteOpen}
        onDeleted={() => {
          setDeleteOpen(false)
          // Deleted record is gone from the detail route — back to the list (locale-aware).
          router.push('/users')
        }}
      />
    </div>
  )
}
