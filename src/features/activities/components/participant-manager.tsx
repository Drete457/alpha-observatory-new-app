'use client'

/**
 * Zero business logic client-side: addParticipantAction/removeParticipantAction re-check
 * activities.write + the pair on the server; results invalidate the roster query.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocale, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { DataTable, createTableColumnHelper } from '@/components/shared/DataTable'
import { toast } from '@/components/ui/use-toast'
import { UserPlus, X } from 'lucide-react'
import type { ActivityParticipantDTO } from '@/types/activity'
import { formatDate } from '@/features/users/lib/display'
import {
  addParticipantAction,
  listParticipantsAction,
  removeParticipantAction,
} from '../actions/activity.actions'
import { addParticipantSchema } from '../schemas/activity.schema'

interface ParticipantFormValues {
  user_id: string
  attended_at: string
  notes: string
}

export interface ParticipantManagerProps {
  activityId: string
  initialRoster: ActivityParticipantDTO[]
  /** Collaborator picker options (active users; first ≤100, ActivityFormOptions shape). */
  userOptions: Array<{ id: string; full_name: string }>
  canWrite: boolean
}

const rosterColumnHelper = createTableColumnHelper<ActivityParticipantDTO>()

export function ParticipantManager({
  activityId,
  initialRoster,
  userOptions,
  canWrite,
}: ParticipantManagerProps) {
  const t = useTranslations('activities')
  const locale = useLocale()
  const queryClient = useQueryClient()

  const rosterKey = useMemo(() => ['participants', activityId] as const, [activityId])

  const rosterQuery = useQuery({
    queryKey: rosterKey,
    queryFn: async () => {
      const result = await listParticipantsAction(activityId)
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
    initialData: initialRoster,
  })

  const roster = rosterQuery.data ?? initialRoster
  const participatingIds = useMemo(() => new Set(roster.map((p) => p.user.id)), [roster])

  const form = useForm<ParticipantFormValues>({
    resolver: zodResolver(
      addParticipantSchema.omit({ activity_id: true })
    ) as unknown as Resolver<ParticipantFormValues>,
    defaultValues: { user_id: '', attended_at: '', notes: '' },
    mode: 'onSubmit',
  })

  const [removeTarget, setRemoveTarget] = useState<ActivityParticipantDTO | null>(null)

  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [])

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: rosterKey })
    // The activity DTO (participants_count) lives under the activities key.
    void queryClient.invalidateQueries({ queryKey: ['activities'] })
  }

  const onAdd = form.handleSubmit(async (values) => {
    const result = await addParticipantAction({ activity_id: activityId, ...values })
    if (result.success) {
      toast({
        title: t('participants.add.success'),
        description: result.data.user.full_name,
      })
      form.reset({ user_id: '', attended_at: '', notes: '' })
      refresh()
      return
    }
    const errorKey = `participants.add.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('participants.add.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof ParticipantFormValues, {
        message: result.error.message,
      })
    }
    if (result.error.code === 'ALREADY_EXISTS') refresh()
  })

  const onRemove = async () => {
    if (!removeTarget) return
    const result = await removeParticipantAction({
      activity_id: activityId,
      user_id: removeTarget.user.id,
    })
    if (result.success) {
      toast({
        title: t('participants.remove.success'),
        description: removeTarget.user.full_name,
      })
    } else {
      const errorKey = `participants.remove.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('participants.remove.errors.generic'),
        description: result.error.message,
      })
    }
    setRemoveTarget(null)
    refresh()
  }

  const columns = useMemo(
    () => [
      rosterColumnHelper.accessor((row) => row.user.full_name, {
        id: 'user',
        header: t('participants.columns.user'),
      }),
      rosterColumnHelper.accessor((row) => row.user.email, {
        id: 'email',
        header: t('participants.columns.email'),
      }),
      rosterColumnHelper.accessor((row) => row.attended_at, {
        id: 'attended_at',
        header: t('participants.columns.attended_at'),
        cell: (info) => formatDate(info.getValue(), locale) || '—',
      }),
      rosterColumnHelper.accessor((row) => row.notes, {
        id: 'notes',
        header: t('participants.columns.notes'),
        cell: (info) => info.getValue() || '—',
      }),
      rosterColumnHelper.display({
        id: 'actions',
        header: '',
        cell: (info) =>
          canWrite ? (
            <div className="flex justify-end">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('participants.remove.label')}
                className="text-destructive"
                onClick={() => setRemoveTarget(info.row.original)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          ) : null,
      }),
    ],
    [t, locale, canWrite]
  )

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold tracking-tight">{t('participants.title')}</h2>

      <DataTable
        columns={columns}
        data={roster}
        ariaLabel={t('participants.title')}
        loading={rosterQuery.isFetching}
      />

      {canWrite ? (
        <form
          ref={formRef}
          onSubmit={onAdd}
          noValidate
          className="flex flex-col gap-4 rounded-md border p-4"
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="participant_user_id">{t('participants.add.user_label')}</Label>
              <Controller
                control={form.control}
                name="user_id"
                render={({ field }) => (
                  <Select
                    value={(field.value as string) || null}
                    items={userOptions
                      .filter((u) => !participatingIds.has(u.id))
                      .map((u) => ({ value: u.id, label: u.full_name }))}
                    onValueChange={(value) => field.onChange(value === null ? '' : String(value))}
                  >
                    <SelectTrigger id="participant_user_id" className="w-full">
                      <SelectValue placeholder={t('form.placeholder')} />
                    </SelectTrigger>
                    <SelectContent>
                      {userOptions
                        .filter((u) => !participatingIds.has(u.id))
                        .map((u) => (
                          <SelectItem key={u.id} value={u.id}>
                            {u.full_name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
              />
              {form.formState.errors.user_id ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.user_id.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="participant_attended_at">
                {t('participants.columns.attended_at')}
              </Label>
              <Input
                id="participant_attended_at"
                type="date"
                aria-invalid={Boolean(form.formState.errors.attended_at)}
                {...form.register('attended_at')}
              />
              {form.formState.errors.attended_at ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.attended_at.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="participant_notes">{t('participants.add.notes_label')}</Label>
              <Textarea
                id="participant_notes"
                rows={2}
                aria-invalid={Boolean(form.formState.errors.notes)}
                {...form.register('notes')}
              />
              {form.formState.errors.notes ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.notes.message}
                </p>
              ) : null}
            </div>
          </div>

          <div>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              <UserPlus aria-hidden="true" />
              {form.formState.isSubmitting
                ? t('participants.add.submitting')
                : t('participants.add.submit')}
            </Button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null)
        }}
        entityName={removeTarget ? `${removeTarget.user.full_name}` : ''}
        onConfirm={onRemove}
      />
    </div>
  )
}
