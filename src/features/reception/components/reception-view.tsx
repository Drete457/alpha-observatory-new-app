'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { Button, buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Link } from '@/i18n/navigation'
import { Plus, Search, UserRound, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { PaginatedResponse } from '@/types/api'
import type { ReceptionEntryDTO } from '@/types/reception'
import { listReceptionEntriesAction } from '../actions/reception.actions'
import type { ReceptionFiltersInput } from '../schemas/reception.schema'
import { formatEntryDateTime } from '../lib/display'

const RECEPTION_QUERY_KEY = ['reception'] as const

type Draft = {
  search: string
  date_from: string
  date_to: string
}

const EMPTY_DRAFT: Draft = { search: '', date_from: '', date_to: '' }

function endOfDayIso(dateOnly: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return undefined
  const end = new Date(`${dateOnly}T00:00:00.000Z`)
  if (Number.isNaN(end.getTime())) return undefined
  end.setUTCDate(end.getUTCDate() + 1)
  end.setUTCMilliseconds(-1)
  return end.toISOString()
}

function draftToFilters(draft: Draft): ReceptionFiltersInput {
  return {
    ...(draft.search.trim() ? { search: draft.search.trim() } : {}),
    ...(draft.date_from ? { date_from: draft.date_from } : {}),
    ...(draft.date_to ? { date_to: endOfDayIso(draft.date_to) ?? draft.date_to } : {}),
  }
}

const columnHelper = createTableColumnHelper<ReceptionEntryDTO>()

export interface ReceptionViewProps {
  initialPage: PaginatedResponse<ReceptionEntryDTO>
  canWrite: boolean
  locale: string
}

export function ReceptionView({ initialPage, canWrite, locale }: ReceptionViewProps) {
  const t = useTranslations('reception')
  const tableT = useTranslations('table')

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [applied, setApplied] = useState<ReceptionFiltersInput>({})
  const [stack, setStack] = useState<Array<string | undefined>>([undefined])
  const [pageIndex, setPageIndex] = useState(0)

  const cursor = stack[pageIndex] ?? undefined

  const query = useQuery({
    queryKey: [...RECEPTION_QUERY_KEY, applied, cursor ?? null],
    queryFn: async () => {
      const result = await listReceptionEntriesAction(applied, { cursor })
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
    draft.search.trim() !== '' || draft.date_from !== '' || draft.date_to !== ''

  const columns = useMemo(
    () => [
      columnHelper.accessor('entry_date', {
        header: t('columns.entry_date'),
        cell: (info) => (
          <Link
            href={`/reception/${info.row.original.id}`}
            className="font-medium text-primary hover:underline"
          >
            {formatEntryDateTime(info.getValue(), locale)}
          </Link>
        ),
      }),
      columnHelper.accessor((row) => row.user?.full_name ?? row.visitor_name ?? '—', {
        id: 'who',
        header: t('columns.who'),
        cell: (info) => {
          const entry = info.row.original
          return (
            <span className="inline-flex items-center gap-1.5">
              {entry.user ? (
                <UserRound aria-hidden="true" className="size-4 text-muted-foreground" />
              ) : null}
              {info.getValue()}
            </span>
          )
        },
      }),
      columnHelper.accessor('purpose', {
        header: t('columns.purpose'),
        cell: (info) => info.getValue() || '—',
      }),
      columnHelper.accessor('visitor_name', {
        id: 'kind',
        header: t('columns.kind'),
        cell: (info) =>
          info.row.original.user ? (
            <Badge>{t('kind.registered')}</Badge>
          ) : (
            <Badge variant="secondary">{t('kind.visitor')}</Badge>
          ),
      }),
      columnHelper.accessor('created_by.full_name', {
        header: t('columns.created_by'),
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
          {canWrite ? (
            <Link href="/reception/new" className={buttonVariants()}>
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
    </div>
  )
}
