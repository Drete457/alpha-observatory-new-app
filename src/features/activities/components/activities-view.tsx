'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { FILTER_NONE } from '@/components/shared/FilterBar'
import { Button, buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Link } from '@/i18n/navigation'
import { Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { PaginatedResponse } from '@/types/api'
import type { ActivityDTO } from '@/types/activity'
import { listActivitiesAction } from '../actions/activity.actions'
import type { ActivityFiltersInput } from '../schemas/activity.schema'
import { endOfDayIso } from '../lib/display'
import { formatDate } from '@/features/users/lib/display'
import { ActivityDeleteDialog } from './activity-delete-dialog'

const ACTIVITIES_QUERY_KEY = ['activities'] as const

type Draft = {
  search: string
  activity_type_id: string
  date_from: string
  date_to: string
}

const EMPTY_DRAFT: Draft = {
  search: '',
  activity_type_id: FILTER_NONE,
  date_from: '',
  date_to: '',
}

function draftToFilters(draft: Draft): ActivityFiltersInput {
  return {
    ...(draft.search.trim() ? { search: draft.search.trim() } : {}),
    ...(draft.activity_type_id !== FILTER_NONE ? { activity_type_id: draft.activity_type_id } : {}),
    ...(draft.date_from ? { date_from: draft.date_from } : {}),
    // Whole-day inclusive: date_to picks land on midnight via dateOnlyToIso (schema);
    // the repository compares lte, so the day-shift keeps the picked day included.
    ...(draft.date_to ? { date_to: endOfDayIso(draft.date_to) ?? draft.date_to } : {}),
  }
}

const columnHelper = createTableColumnHelper<ActivityDTO>()

export interface ActivitiesViewProps {
  initialPage: PaginatedResponse<ActivityDTO>
  typeOptions: Array<{ id: string; name: string }>
  canWrite: boolean
  canDelete: boolean
  canManageTypes: boolean
  locale: string
}

export function ActivitiesView({
  initialPage,
  typeOptions,
  canWrite,
  canDelete,
  canManageTypes,
  locale,
}: ActivitiesViewProps) {
  const t = useTranslations('activities')
  const tableT = useTranslations('table')
  const queryClient = useQueryClient()

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [applied, setApplied] = useState<ActivityFiltersInput>({})
  const [stack, setStack] = useState<Array<string | undefined>>([undefined])
  const [pageIndex, setPageIndex] = useState(0)

  const cursor = stack[pageIndex] ?? undefined

  const query = useQuery({
    queryKey: [...ACTIVITIES_QUERY_KEY, applied, cursor ?? null],
    queryFn: async () => {
      const result = await listActivitiesAction(applied, { cursor })
      if (!result.success) {
        throw new Error(result.error.message)
      }
      return result.data
    },
    initialData:
      cursor === undefined && Object.keys(applied).length === 0 ? initialPage : undefined,
  })

  const page = query.data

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

  const goPrevious = () => {
    setPageIndex((i) => Math.max(0, i - 1))
  }

  const hasActiveFilters =
    draft.search.trim() !== '' ||
    draft.activity_type_id !== FILTER_NONE ||
    draft.date_from !== '' ||
    draft.date_to !== ''

  const [deleteTarget, setDeleteTarget] = useState<ActivityDTO | null>(null)

  const columns = useMemo(
    () => [
      columnHelper.accessor('title', {
        header: t('columns.title'),
        cell: (info) => (
          <Link
            href={`/activities/${info.row.original.id}`}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {info.getValue()}
          </Link>
        ),
      }),
      columnHelper.accessor((row) => row.activity_type.name, {
        id: 'type',
        header: t('columns.type'),
        cell: (info) => <Badge variant="secondary">{info.getValue()}</Badge>,
      }),
      columnHelper.accessor((row) => row.activity_date, {
        id: 'activity_date',
        header: t('columns.date'),
        cell: (info) => formatDate(info.getValue(), locale),
      }),
      columnHelper.accessor((row) => row.participants_count, {
        id: 'participants',
        header: t('columns.participants'),
        cell: (info) => String(info.getValue()),
      }),
      columnHelper.accessor((row) => row.created_at, {
        id: 'created_at',
        header: t('columns.created_at'),
        cell: (info) => formatDate(info.getValue(), locale),
      }),
      columnHelper.display({
        id: 'actions',
        header: '',
        cell: (info) => (
          <div className="flex items-center justify-end gap-1">
            {canWrite ? (
              <Link
                href={`/activities/${info.row.original.id}/edit`}
                className={buttonVariants({ size: 'icon-sm', variant: 'ghost' })}
                aria-label={t('actions.edit')}
              >
                <Pencil aria-hidden="true" />
              </Link>
            ) : null}
            {canDelete ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('actions.delete')}
                className="text-destructive"
                onClick={() => setDeleteTarget(info.row.original)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        ),
      }),
    ],
    [t, locale, canWrite, canDelete]
  )

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            applyFilters()
          }}
        >
          <div className="relative min-w-52 flex-1 sm:max-w-xs">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              value={draft.search}
              onChange={(event) => setDraft((prev) => ({ ...prev, search: event.target.value }))}
              placeholder={t('filters.search_placeholder')}
              aria-label={t('filters.search_placeholder')}
              className="pl-8"
            />
          </div>

          <Select
            value={draft.activity_type_id}
            onValueChange={(value) =>
              setDraft((prev) => ({ ...prev, activity_type_id: String(value ?? FILTER_NONE) }))
            }
            items={[
              { value: FILTER_NONE, label: tableT('all') },
              ...typeOptions.map((option) => ({ value: option.id, label: option.name })),
            ]}
          >
            <SelectTrigger aria-label={t('filters.type')} className="w-fit min-w-36">
              <SelectValue placeholder={t('filters.type')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FILTER_NONE}>{tableT('all')}</SelectItem>
              {typeOptions.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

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

        <div className="flex items-center gap-2">
          {canManageTypes ? (
            <Link href="/activities/types" className={buttonVariants({ variant: 'outline' })}>
              {t('types.title')}
            </Link>
          ) : null}
          {canWrite ? (
            <Link href="/activities/new" className={buttonVariants()}>
              <Plus aria-hidden="true" />
              {t('actions.create')}
            </Link>
          ) : null}
        </div>
      </div>

      <DataTable
        columns={columns}
        data={page?.data ?? []}
        ariaLabel={t('title')}
        loading={query.isFetching}
        hasNextPage={page?.hasNextPage ?? false}
        hasPreviousPage={page?.hasPreviousPage ?? false}
        onNextPage={goNext}
        onPreviousPage={goPrevious}
      />

      <ActivityDeleteDialog
        activity={deleteTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        onDeleted={() => {
          setDeleteTarget(null)
          void queryClient.invalidateQueries({ queryKey: ACTIVITIES_QUERY_KEY })
        }}
      />
    </div>
  )
}
