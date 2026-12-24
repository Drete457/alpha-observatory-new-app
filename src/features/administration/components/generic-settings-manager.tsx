'use client'

/**
 * Rendered ONLY on the settings.manage-gated route (defense-in-depth: every action
 * re-checks server-side).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocale, useTranslations } from 'next-intl'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/components/ui/use-toast'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import type { GenericSettingDTO } from '@/types/settings'
import { deleteGenericSettingAction, listGenericSettingsAction } from '../actions/settings.actions'
import { SettingsForm } from './settings-form'
import { settingValuePreview } from '../lib/display'
import { formatDate } from '@/features/users/lib/display'

const SETTINGS_QUERY_KEY = ['generic-settings'] as const

const columnHelper = createTableColumnHelper<GenericSettingDTO>()

export function GenericSettingsManager() {
  const t = useTranslations('administration')
  const locale = useLocale()
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: async () => {
      const result = await listGenericSettingsAction()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
  })

  const rows = useMemo(() => query.data ?? [], [query.data])

  const [dialog, setDialog] = useState<{
    mode: 'create' | 'edit'
    row: GenericSettingDTO | null
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<GenericSettingDTO | null>(null)

  const refresh = () => void queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY })

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const result = await deleteGenericSettingAction({ id: deleteTarget.id })
    if (result.success) {
      toast({ title: t('settings.delete.success'), description: deleteTarget.id })
    } else {
      const errorKey = `settings.delete.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('settings.delete.errors.generic'),
        description: result.error.message,
      })
    }
    setDeleteTarget(null)
    refresh()
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('id', { header: t('settings.columns.id') }),
      columnHelper.accessor('type', {
        header: t('settings.columns.type'),
        cell: (info) => <Badge variant="secondary">{info.getValue()}</Badge>,
      }),
      columnHelper.accessor('value', {
        header: t('settings.columns.value'),
        cell: (info) => (
          <span className="break-all font-mono text-xs">
            {settingValuePreview(info.getValue(), info.row.original.type)}
          </span>
        ),
      }),
      columnHelper.accessor('description', {
        header: t('settings.columns.description'),
        cell: (info) => info.getValue() || '—',
      }),
      columnHelper.accessor('updated_at', {
        header: t('settings.columns.updated_at'),
        cell: (info) => (
          <span title={info.getValue()}>
            {formatDate(info.getValue(), locale)}
            {info.row.original.updated_by ? ` · ${info.row.original.updated_by.full_name}` : ''}
          </span>
        ),
      }),
      columnHelper.display({
        id: 'actions',
        header: '',
        cell: (info) => (
          <div className="flex items-center justify-end gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('settings.actions.edit')}
              onClick={() => setDialog({ mode: 'edit', row: info.row.original })}
            >
              <Pencil aria-hidden="true" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('settings.actions.delete')}
              className="text-destructive"
              onClick={() => setDeleteTarget(info.row.original)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        ),
      }),
    ],
    // setDialog/setDeleteTarget are stable setState refs; refresh closes over queryClient.
    [t, locale, refresh] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t('settings.hint')}</p>
        <Button onClick={() => setDialog({ mode: 'create', row: null })}>
          <Plus aria-hidden="true" />
          {t('settings.actions.create')}
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={rows}
        ariaLabel={t('settings.title')}
        loading={query.isFetching}
      />

      {dialog ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null)
          }}
        >
          <DialogContent showCloseButton={false} className="max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {t(dialog.mode === 'edit' ? 'settings.edit.title' : 'settings.create.title')}
              </DialogTitle>
              <DialogDescription>{t('settings.dialog.description')}</DialogDescription>
            </DialogHeader>
            <SettingsForm
              row={dialog.row}
              onSaved={() => {
                setDialog(null)
                refresh()
              }}
              onCancel={() => setDialog(null)}
            />
          </DialogContent>
        </Dialog>
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        entityName={deleteTarget?.id ?? ''}
        onConfirm={confirmDelete}
      />
    </div>
  )
}
