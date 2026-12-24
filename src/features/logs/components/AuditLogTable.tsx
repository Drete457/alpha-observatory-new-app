'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { FILTER_NONE } from '@/components/shared/FilterBar'
import { X, Eye } from 'lucide-react'
import type { PaginatedResponse } from '@/types/api'
import type { AuditLogDTO } from '@/types/audit-log'
import { endOfDayIso } from '@/features/activities/lib/display'
import { formatEntryDateTime } from '@/features/reception/lib/display'
import { listAuditLogsAction, logFilterOptionsAction } from '../actions/logs.actions'
import type { AuditLogFiltersInput } from '../schemas/logs.schema'

const LOGS_QUERY_KEY = ['audit-logs'] as const
const OPTIONS_QUERY_KEY = ['audit-log-options'] as const

const ACTIONS = [
  'create',
  'update',
  'delete',
  'approve',
  'reject',
  'login',
  'logout',
  'export',
  'import',
] as const

const ACTION_VARIANT: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  create: 'default',
  approve: 'default',
  update: 'secondary',
  delete: 'destructive',
  reject: 'destructive',
  login: 'outline',
  logout: 'outline',
  export: 'outline',
  import: 'outline',
}

type Draft = {
  action: string
  user_id: string
  entity_type: string
  date_from: string
  date_to: string
}

const EMPTY_DRAFT: Draft = {
  action: FILTER_NONE,
  user_id: FILTER_NONE,
  entity_type: FILTER_NONE,
  date_from: '',
  date_to: '',
}

function draftToFilters(draft: Draft): AuditLogFiltersInput {
  return {
    // Draft holds the Select string; the schema enum re-validates server-side.
    ...(draft.action !== FILTER_NONE
      ? { action: draft.action as AuditLogFiltersInput['action'] }
      : {}),
    ...(draft.user_id !== FILTER_NONE ? { user_id: draft.user_id } : {}),
    ...(draft.entity_type !== FILTER_NONE ? { entity_type: draft.entity_type } : {}),
    ...(draft.date_from ? { date_from: draft.date_from } : {}),
    ...(draft.date_to ? { date_to: endOfDayIso(draft.date_to) ?? draft.date_to } : {}),
  }
}

const columnHelper = createTableColumnHelper<AuditLogDTO>()

export interface AuditLogTableProps {
  initialPage: PaginatedResponse<AuditLogDTO>
  initialOptions: { entity_types: string[]; users: Array<{ id: string; full_name: string }> }
  locale: string
}

export function AuditLogTable({ initialPage, initialOptions, locale }: AuditLogTableProps) {
  const t = useTranslations('logs')
  const tableT = useTranslations('table')

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [applied, setApplied] = useState<AuditLogFiltersInput>({})
  const [stack, setStack] = useState<Array<string | undefined>>([undefined])
  const [pageIndex, setPageIndex] = useState(0)
  const [detailId, setDetailId] = useState<string | null>(null)

  const cursor = stack[pageIndex] ?? undefined

  const optionsQuery = useQuery({
    queryKey: OPTIONS_QUERY_KEY,
    queryFn: async () => {
      const result = await logFilterOptionsAction()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
    initialData: initialOptions,
  })

  const query = useQuery({
    queryKey: [...LOGS_QUERY_KEY, applied, cursor ?? null],
    queryFn: async () => {
      const result = await listAuditLogsAction(applied, { cursor })
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
    initialData:
      cursor === undefined && Object.keys(applied).length === 0 ? initialPage : undefined,
  })

  const page = query.data
  const options = optionsQuery.data

  const applyFilters = () => {
    setApplied(draftToFilters(draft))
    setStack([undefined])
    setPageIndex(0)
  }

  const clearFilters = () => {
    setDraft(EMPTY_DRAFT)
    setApplied({})
    setStack([undefined])
    setPageIndex(0)
  }

  const goNext = () => {
    const nextCursor = page?.nextCursor
    if (!nextCursor) return
    setStack((prev) => (prev.length > pageIndex + 1 ? prev : [...prev, nextCursor]))
    setPageIndex((i) => i + 1)
  }

  const goPrevious = () => setPageIndex((i) => Math.max(0, i - 1))

  const hasActiveFilters =
    draft.action !== FILTER_NONE ||
    draft.user_id !== FILTER_NONE ||
    draft.entity_type !== FILTER_NONE ||
    draft.date_from !== '' ||
    draft.date_to !== ''

  const detail = useMemo(
    () => page?.data.find((row) => row.id === detailId) ?? null,
    [page, detailId]
  )

  const columns = useMemo(
    () => [
      columnHelper.accessor('occurred_at', {
        header: t('columns.occurred_at'),
        cell: (info) => (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
            onClick={() => setDetailId(info.row.original.id)}
            aria-label={t('actions.view_payload')}
          >
            <Eye aria-hidden="true" className="size-3.5 text-muted-foreground" />
            {formatEntryDateTime(info.getValue(), locale)}
          </button>
        ),
      }),
      columnHelper.accessor('action', {
        header: t('columns.action'),
        cell: (info) => (
          <Badge variant={ACTION_VARIANT[info.getValue()] ?? 'secondary'}>
            {t(`actions.${info.getValue()}`)}
          </Badge>
        ),
      }),
      columnHelper.accessor((row) => row.user?.full_name ?? '—', {
        id: 'user',
        header: t('columns.user'),
      }),
      columnHelper.accessor('entity_type', {
        header: t('columns.entity'),
        cell: (info) => (
          <span className="flex flex-col leading-tight">
            <span>{info.getValue()}</span>
            <span className="font-mono text-xs text-muted-foreground">
              {info.row.original.entity_id.slice(0, 8)}…
            </span>
          </span>
        ),
      }),
      columnHelper.accessor('ip_address', {
        header: t('columns.ip'),
        cell: (info) => <span className="font-mono text-xs">{info.getValue() ?? '—'}</span>,
      }),
    ],
    [t, locale]
  )

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          applyFilters()
        }}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="filter_action" className="text-xs text-muted-foreground">
            {t('filters.action')}
          </Label>
          <Select
            value={draft.action}
            onValueChange={(value) =>
              setDraft((prev) => ({ ...prev, action: String(value ?? FILTER_NONE) }))
            }
            items={[
              { value: FILTER_NONE, label: tableT('all') },
              ...ACTIONS.map((action) => ({ value: action, label: t(`actions.${action}`) })),
            ]}
          >
            <SelectTrigger id="filter_action" aria-label={t('filters.action')} className="w-36">
              <SelectValue placeholder={t('filters.action')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FILTER_NONE}>{tableT('all')}</SelectItem>
              {ACTIONS.map((action) => (
                <SelectItem key={action} value={action}>
                  {t(`actions.${action}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="filter_user" className="text-xs text-muted-foreground">
            {t('filters.user')}
          </Label>
          <Select
            value={draft.user_id}
            onValueChange={(value) =>
              setDraft((prev) => ({ ...prev, user_id: String(value ?? FILTER_NONE) }))
            }
            items={[
              { value: FILTER_NONE, label: tableT('all') },
              ...options.users.map((user) => ({ value: user.id, label: user.full_name })),
            ]}
          >
            <SelectTrigger id="filter_user" aria-label={t('filters.user')} className="w-44">
              <SelectValue placeholder={t('filters.user')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FILTER_NONE}>{tableT('all')}</SelectItem>
              {options.users.map((user) => (
                <SelectItem key={user.id} value={user.id}>
                  {user.full_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="filter_entity" className="text-xs text-muted-foreground">
            {t('filters.entity_type')}
          </Label>
          <Select
            value={draft.entity_type}
            onValueChange={(value) =>
              setDraft((prev) => ({ ...prev, entity_type: String(value ?? FILTER_NONE) }))
            }
            items={[
              { value: FILTER_NONE, label: tableT('all') },
              ...options.entity_types.map((entity) => ({ value: entity, label: entity })),
            ]}
          >
            <SelectTrigger
              id="filter_entity"
              aria-label={t('filters.entity_type')}
              className="w-40"
            >
              <SelectValue placeholder={t('filters.entity_type')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FILTER_NONE}>{tableT('all')}</SelectItem>
              {options.entity_types.map((entity) => (
                <SelectItem key={entity} value={entity}>
                  {entity}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="filter_date_from" className="text-xs text-muted-foreground">
            {t('filters.date_from')}
          </Label>
          <Input
            id="filter_date_from"
            type="date"
            value={draft.date_from}
            onChange={(event) => setDraft((prev) => ({ ...prev, date_from: event.target.value }))}
            className="w-40"
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="filter_date_to" className="text-xs text-muted-foreground">
            {t('filters.date_to')}
          </Label>
          <Input
            id="filter_date_to"
            type="date"
            value={draft.date_to}
            onChange={(event) => setDraft((prev) => ({ ...prev, date_to: event.target.value }))}
            className="w-40"
          />
        </div>

        <div className="flex items-center gap-2">
          <Button type="submit">{tableT('apply_filters')}</Button>
          {hasActiveFilters && (
            <Button type="button" variant="ghost" onClick={clearFilters}>
              <X aria-hidden="true" />
              {tableT('clear_filters')}
            </Button>
          )}
        </div>
      </form>

      <DataTable
        columns={columns}
        data={page?.data ?? []}
        ariaLabel={t('title')}
        loading={query.isFetching}
        hasNextPage={page?.hasNextPage ?? false}
        hasPreviousPage={page?.hasPreviousPage ?? false}
        onNextPage={goNext}
        onPreviousPage={goPrevious}
        pageNumber={pageIndex + 1}
      />

      <Dialog open={detail !== null} onOpenChange={(open) => !open && setDetailId(null)}>
        <DialogContent className="max-w-2xl" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('dialog.title')}</DialogTitle>
            <DialogDescription>{t('dialog.description')}</DialogDescription>
          </DialogHeader>
          {detail ? (
            <div className="flex flex-col gap-3 text-sm">
              <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t('dialog.fields.occurred_at')}
                  </dt>
                  <dd>{formatEntryDateTime(detail.occurred_at, locale)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('dialog.fields.action')}</dt>
                  <dd>
                    <Badge variant={ACTION_VARIANT[detail.action] ?? 'secondary'}>
                      {t(`actions.${detail.action}`)}
                    </Badge>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('dialog.fields.user')}</dt>
                  <dd>{detail.user?.full_name ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('dialog.fields.entity')}</dt>
                  <dd className="font-mono text-xs">
                    {detail.entity_type}:{detail.entity_id}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('dialog.fields.ip')}</dt>
                  <dd className="font-mono text-xs">{detail.ip_address ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('dialog.fields.user_agent')}</dt>
                  <dd className="break-all font-mono text-xs">{detail.user_agent ?? '—'}</dd>
                </div>
              </dl>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="mb-1 text-xs text-muted-foreground">
                    {t('dialog.payload.previous')}
                  </p>
                  <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs">
                    {JSON.stringify(detail.previous_data, null, 2) ?? 'null'}
                  </pre>
                </div>
                <div>
                  <p className="mb-1 text-xs text-muted-foreground">{t('dialog.payload.new')}</p>
                  <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs">
                    {JSON.stringify(detail.new_data, null, 2) ?? 'null'}
                  </pre>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{t('dialog.masking_note')}</p>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDetailId(null)}>
              {t('dialog.close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
