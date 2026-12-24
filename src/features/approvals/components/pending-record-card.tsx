'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Link, useRouter } from '@/i18n/navigation'
import { Check, X } from 'lucide-react'
import type { PendingRegistrationDTO } from '@/types/pending-registration'
import { formatDate } from '@/features/users/lib/display'
import { ReviewDialog } from './review-dialog'

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  const t = useTranslations('approvals')
  const shown = value === null || value === undefined || value === '' ? '—' : value
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="text-sm">{shown}</dd>
      <span className="sr-only">{shown === '—' ? t('detail.not_set') : ''}</span>
    </div>
  )
}

export interface PendingRecordCardProps {
  registration: PendingRegistrationDTO
  canApprove: boolean
  canReject: boolean
}

export function PendingRecordCard({ registration, canApprove, canReject }: PendingRecordCardProps) {
  const t = useTranslations('approvals')
  const locale = useLocale()
  const router = useRouter()
  const [dialog, setDialog] = useState<'approve' | 'reject' | null>(null)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{registration.full_name}</h1>
          <Badge variant="secondary">{t(`status.${registration.status}`)}</Badge>
          {registration.email_exists_in_users ? (
            <Badge variant="destructive">{t('email_conflict')}</Badge>
          ) : null}
          {registration.role ? (
            <Badge variant="outline">{registration.role.name}</Badge>
          ) : (
            <Badge variant="outline">{t('detail.role_fallback')}</Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canApprove ? (
            <Button onClick={() => setDialog('approve')}>
              <Check aria-hidden="true" />
              {t('actions.approve')}
            </Button>
          ) : null}
          {canReject ? (
            <Button variant="destructive" onClick={() => setDialog('reject')}>
              <X aria-hidden="true" />
              {t('actions.reject')}
            </Button>
          ) : null}
          <Link href="/approvals" className={buttonVariants({ variant: 'ghost' })}>
            {t('back_to_list')}
          </Link>
        </div>
      </div>

      <Card className="max-w-4xl">
        <CardHeader>
          <CardTitle>{t('detail.card_title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t('columns.email')} value={registration.email} />
            <Field
              label={t('detail.contact_type')}
              value={
                registration.contact_type
                  ? t(`options.contact_type.${registration.contact_type}`)
                  : ''
              }
            />
            <Field
              label={t('detail.gender')}
              value={registration.gender ? t(`options.gender.${registration.gender}`) : ''}
            />
            <Field
              label={t('detail.group_age')}
              value={registration.group_age ? t(`options.group_age.${registration.group_age}`) : ''}
            />
            <Field label={t('detail.occupation')} value={registration.occupation} />
            <Field label={t('detail.local_hour')} value={registration.local_hour} />
            <Field
              label={t('detail.media_contacted')}
              value={
                registration.media_contacted && registration.media_contacted.length > 0
                  ? registration.media_contacted.join(', ')
                  : ''
              }
            />
            <Field
              label={t('detail.social')}
              value={
                registration.social && registration.social.length > 0
                  ? registration.social.map((e) => `${e.platform}: ${e.handle}`).join(', ')
                  : ''
              }
            />
            <Field
              label={t('detail.first_activity_date')}
              value={
                registration.first_activity_date
                  ? formatDate(registration.first_activity_date.toISOString(), locale)
                  : ''
              }
            />
            <Field label={t('detail.country')} value={registration.country?.name ?? ''} />
            <Field
              label={t('detail.followed_by')}
              value={registration.followed_by?.full_name ?? ''}
            />
            <Field
              label={t('detail.contacted_by')}
              value={registration.contacted_by?.full_name ?? ''}
            />
            <Field
              label={t('columns.submitted_at')}
              value={formatDate(registration.submitted_at, locale)}
            />
            {registration.reviewed_at ? (
              <>
                <Field
                  label={t('detail.reviewed_at')}
                  value={formatDate(registration.reviewed_at, locale)}
                />
                <Field
                  label={t('detail.reviewed_by')}
                  value={registration.reviewed_by?.full_name ?? ''}
                />
                <Field label={t('detail.review_notes')} value={registration.review_notes ?? ''} />
                {registration.promoted_to_user ? (
                  <Field
                    label={t('detail.promoted_to_user')}
                    value={
                      <Link
                        href={`/users/${registration.promoted_to_user.id}`}
                        className="text-primary underline-offset-4 hover:underline"
                      >
                        {registration.promoted_to_user.full_name}
                      </Link>
                    }
                  />
                ) : null}
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <ReviewDialog
        registration={dialog ? registration : null}
        mode={dialog ?? 'approve'}
        onOpenChange={(open) => {
          if (!open) setDialog(null)
        }}
        onDone={() => {
          setDialog(null)
          router.refresh()
        }}
      />
    </div>
  )
}
