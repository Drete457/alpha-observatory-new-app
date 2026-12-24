'use client'

import { useEffect, useRef } from 'react'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useLocale, useTranslations } from 'next-intl'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/use-toast'
import type { PendingRegistrationDTO } from '@/types/pending-registration'
import { formatDate } from '@/features/users/lib/display'
import { approveRegistrationAction, rejectRegistrationAction } from '../actions/approval.actions'
import { approveRegistrationSchema, rejectRegistrationSchema } from '../schemas/approval.schema'

interface ReviewFormValues {
  review_notes: string
}

export interface ReviewDialogProps {
  registration: PendingRegistrationDTO | null
  mode: 'approve' | 'reject'
  onOpenChange: (open: boolean) => void
  onDone: (result: 'approved' | 'rejected') => void
}

export function ReviewDialog({ registration, mode, onOpenChange, onDone }: ReviewDialogProps) {
  const t = useTranslations('approvals')
  const locale = useLocale()
  const formRef = useRef<HTMLFormElement>(null)

  const schema = mode === 'approve' ? approveRegistrationSchema : rejectRegistrationSchema
  const form = useForm<ReviewFormValues>({
    // omit({ id: true }): id is never a form field (see header comment).
    resolver: zodResolver(schema.omit({ id: true })) as unknown as Resolver<ReviewFormValues>,
    defaultValues: { review_notes: '' },
    mode: 'onSubmit',
  })

  // Fresh form state per opened dialog: the component stays mounted between reviews
  // (registration=null), so submit attempts/errors from a previous review must not
  // leak into the next one (e.g. approve's empty-notes attempt showing in reject).
  useEffect(() => {
    if (registration) form.reset({ review_notes: '' })
    // form.reset is a stable RHF ref; re-run only when a new target opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registration?.id, mode])

  // data-ready marker (SSR renders the form before hydration; e2e waits on it).
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  })

  const submit = form.handleSubmit(async (values) => {
    if (!registration) return
    const notes = values.review_notes.trim()
    // Approve: notes only when non-empty (optional field). Reject: always (required).
    const payload =
      mode === 'approve'
        ? { id: registration.id, ...(notes ? { review_notes: notes } : {}) }
        : { id: registration.id, review_notes: values.review_notes }
    const result =
      mode === 'approve'
        ? await approveRegistrationAction(payload)
        : await rejectRegistrationAction(payload)

    if (result.success) {
      toast({
        title: t(mode === 'approve' ? 'approve.success' : 'reject.success'),
        description: registration.full_name,
      })
      onDone(mode === 'approve' ? 'approved' : 'rejected')
      onOpenChange(false)
      return
    }

    // ActionResult errors → localized toast; field-level server errors highlight the
    // notes field (form field name matches error.field when it is review_notes).
    const key = `errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(key) ? t(key) : t('errors.generic'),
      description: result.error.message,
    })
    if (result.error.field === 'review_notes') {
      form.setError('review_notes', { message: result.error.message })
    }
    if (result.error.code !== 'INTERNAL_ERROR') {
      // Predictable rejection (already reviewed, duplicate email) — refresh the list.
      onDone(mode === 'approve' ? 'approved' : 'rejected')
      onOpenChange(false)
    }
  })

  const title = registration
    ? mode === 'approve'
      ? t('approve.title', { name: registration.full_name })
      : t('reject.title', { name: registration.full_name })
    : ''

  return (
    <Dialog
      open={registration !== null}
      onOpenChange={(open) => !form.formState.isSubmitting && onOpenChange(open)}
    >
      <DialogContent showCloseButton={false} className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t(mode === 'approve' ? 'approve.description' : 'reject.description')}
          </DialogDescription>
        </DialogHeader>

        {registration ? (
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                {t('columns.email')}
              </dt>
              <dd className="break-all">{registration.email}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                {t('columns.contact_type')}
              </dt>
              <dd>
                {registration.contact_type
                  ? t(`options.contact_type.${registration.contact_type}`)
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                {t('columns.proposed_role')}
              </dt>
              <dd>{registration.role?.name ?? t('detail.role_fallback')}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                {t('columns.submitted_at')}
              </dt>
              <dd>{formatDate(registration.submitted_at, locale)}</dd>
            </div>
          </dl>
        ) : null}

        <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="review_notes">
              {t(mode === 'approve' ? 'approve.notes_label' : 'reject.notes_label')}
            </Label>
            <Textarea
              id="review_notes"
              rows={3}
              aria-invalid={Boolean(form.formState.errors.review_notes)}
              {...form.register('review_notes')}
            />
            {form.formState.errors.review_notes ? (
              <p role="alert" className="text-sm text-destructive">
                {form.formState.errors.review_notes.message}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={form.formState.isSubmitting}
              onClick={() => onOpenChange(false)}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant={mode === 'approve' ? 'default' : 'destructive'}
              disabled={form.formState.isSubmitting}
            >
              {form.formState.isSubmitting
                ? t('submitting')
                : t(mode === 'approve' ? 'approve.confirm' : 'reject.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
