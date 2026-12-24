'use client'

/**
 * UX per row: inline edit dialog (name/description/is_active), activate/deactivate
 * toggle, hard-delete via the shared ConfirmDialog with the RESTRICT-FK message surfaced
 * when any activity (soft-deleted included) still references the type — the usage count
 * column makes that state visible BEFORE the attempt.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocale, useTranslations } from 'next-intl'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/components/ui/use-toast'
import { ArrowLeft, Pencil, Plus, Power, Trash2 } from 'lucide-react'
import { Link } from '@/i18n/navigation'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { ActivityTypeWithUsage } from '@/types/activity'
import {
  createActivityTypeAction,
  deleteActivityTypeAction,
  listActivityTypesAction,
  updateActivityTypeAction,
} from '../actions/activity.actions'
import { createActivityTypeSchema, updateActivityTypeSchema } from '../schemas/activity-type.schema'
import { formatDate } from '@/features/users/lib/display'

const TYPES_QUERY_KEY = ['activity-types'] as const

const columnHelper = createTableColumnHelper<ActivityTypeWithUsage>()

interface TypeFormValues {
  name: string
  description: string
  is_active: boolean
}

function TypeDialog({
  open,
  mode,
  row,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  mode: 'create' | 'edit'
  row: ActivityTypeWithUsage | null
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const t = useTranslations('activities')
  const schema =
    mode === 'edit' ? updateActivityTypeSchema.omit({ id: true }) : createActivityTypeSchema
  const form = useForm<TypeFormValues>({
    resolver: zodResolver(schema) as unknown as Resolver<TypeFormValues>,
    defaultValues: {
      name: row?.name ?? '',
      description: row?.description ?? '',
      is_active: row?.is_active ?? true,
    },
    mode: 'onSubmit',
  })
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [open])

  const submit = form.handleSubmit(async (values) => {
    const payload = mode === 'edit' && row ? { id: row.id, ...values } : values
    const result =
      mode === 'edit'
        ? await updateActivityTypeAction(payload)
        : await createActivityTypeAction(payload)

    if (result.success) {
      toast({
        title: t(mode === 'edit' ? 'types.edit.success' : 'types.create.success'),
        description: result.data.name,
      })
      onSaved()
      onOpenChange(false)
      return
    }
    const errorKey = `types.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('types.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof TypeFormValues, { message: result.error.message })
    }
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !form.formState.isSubmitting && onOpenChange(next)}>
      <DialogContent showCloseButton={false} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t(mode === 'edit' ? 'types.edit.title' : 'types.create.title')}
          </DialogTitle>
          <DialogDescription>{t('types.dialog.description')}</DialogDescription>
        </DialogHeader>

        <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="type_name">{t('types.fields.name')}</Label>
            <Input
              id="type_name"
              autoComplete="off"
              aria-invalid={Boolean(form.formState.errors.name)}
              {...form.register('name')}
            />
            {form.formState.errors.name ? (
              <p role="alert" className="text-sm text-destructive">
                {form.formState.errors.name.message}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="type_description">{t('types.fields.description')}</Label>
            <Textarea id="type_description" rows={3} {...form.register('description')} />
            {form.formState.errors.description ? (
              <p role="alert" className="text-sm text-destructive">
                {form.formState.errors.description.message}
              </p>
            ) : null}
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              {...form.register('is_active')}
            />
            {t('types.fields.is_active')}
          </label>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={form.formState.isSubmitting}
              onClick={() => onOpenChange(false)}
            >
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting
                ? t('submitting')
                : t(mode === 'edit' ? 'types.edit.confirm' : 'types.create.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function ActivityTypesManager({ canManage }: { canManage: boolean }) {
  const t = useTranslations('activities')
  const locale = useLocale()
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: TYPES_QUERY_KEY,
    queryFn: async () => {
      const result = await listActivityTypesAction(true)
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
  })

  const rows = useMemo(() => query.data ?? [], [query.data])

  const [dialog, setDialog] = useState<{
    mode: 'create' | 'edit'
    row: ActivityTypeWithUsage | null
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ActivityTypeWithUsage | null>(null)

  const refresh = () => void queryClient.invalidateQueries({ queryKey: TYPES_QUERY_KEY })

  const toggleActive = async (row: ActivityTypeWithUsage) => {
    const result = await updateActivityTypeAction({ id: row.id, is_active: !row.is_active })
    if (result.success) {
      toast({
        title: t(row.is_active ? 'types.deactivate.success' : 'types.activate.success'),
        description: row.name,
      })
    } else {
      const errorKey = `types.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('types.errors.generic'),
        description: result.error.message,
      })
    }
    refresh()
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const result = await deleteActivityTypeAction({ id: deleteTarget.id })
    if (result.success) {
      toast({ title: t('types.delete.success'), description: deleteTarget.name })
    } else {
      const errorKey = `types.delete.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('types.delete.errors.generic'),
        description: result.error.message,
      })
    }
    setDeleteTarget(null)
    refresh()
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', { header: t('types.columns.name') }),
      columnHelper.accessor('description', {
        header: t('types.columns.description'),
        cell: (info) => info.getValue() || '—',
      }),
      columnHelper.accessor('is_active', {
        id: 'is_active',
        header: t('types.columns.status'),
        cell: (info) =>
          info.getValue() ? (
            <Badge>{t('types.active')}</Badge>
          ) : (
            <Badge variant="secondary">{t('types.inactive')}</Badge>
          ),
      }),
      columnHelper.accessor('activities_count', {
        id: 'activities_count',
        header: t('types.columns.usage'),
        cell: (info) => String(info.getValue()),
      }),
      columnHelper.accessor('created_at', {
        id: 'created_at',
        header: t('types.columns.created_at'),
        cell: (info) => formatDate(info.getValue().toISOString(), locale),
      }),
      columnHelper.display({
        id: 'actions',
        header: '',
        cell: (info) =>
          canManage ? (
            <div className="flex items-center justify-end gap-1">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('types.actions.edit')}
                onClick={() => setDialog({ mode: 'edit', row: info.row.original })}
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={
                  info.row.original.is_active
                    ? t('types.actions.deactivate')
                    : t('types.actions.activate')
                }
                onClick={() => toggleActive(info.row.original)}
              >
                <Power aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('types.actions.delete')}
                className="text-destructive"
                onClick={() => setDeleteTarget(info.row.original)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          ) : null,
      }),
    ],
    // toggleActive closes over refresh/queryClient — stable per render is fine here
    // (DataTable re-renders anyway when rows change).
    [t, locale, canManage, refresh] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/activities"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back_to_list')}
        </Link>
        {canManage ? (
          <Button onClick={() => setDialog({ mode: 'create', row: null })}>
            <Plus aria-hidden="true" />
            {t('types.actions.create')}
          </Button>
        ) : null}
      </div>

      <DataTable
        columns={columns}
        data={rows}
        ariaLabel={t('types.title')}
        loading={query.isFetching}
      />

      {dialog ? (
        <TypeDialog
          open
          mode={dialog.mode}
          row={dialog.row}
          onOpenChange={(open) => !open && setDialog(null)}
          onSaved={refresh}
        />
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        entityName={deleteTarget?.name ?? ''}
        onConfirm={confirmDelete}
      />
    </div>
  )
}
