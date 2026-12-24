'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { FilterBar } from '@/components/shared/FilterBar'
import { Button, buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Link } from '@/i18n/navigation'
import { Check, Eye, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { PaginatedResponse } from '@/types/api'
import type { PendingRegistrationDTO } from '@/types/pending-registration'
import { formatDate } from '@/features/users/lib/display'
import { listPendingAction } from '../actions/approval.actions'
import type { PendingFiltersInput } from '../schemas/approval.schema'
import { ReviewDialog } from './review-dialog'

const PENDING_QUERY_KEY = ['pending-registrations'] as const

type Draft = { search: string }
const EMPTY_DRAFT: Draft = { search: '' }

function draftToFilters(draft: Draft): PendingFiltersInput {
  return draft.search.trim() ? { search: draft.search.trim() } : {}
}

const columnHelper = createTableColumnHelper<PendingRegistrationDTO>()

export interface ApprovalsViewProps {
  initialPage: PaginatedResponse<PendingRegistrationDTO>
  canApprove: boolean
  canReject: boolean
  locale: string
}

export function ApprovalsView({ initialPage, canApprove, canReject, locale }: ApprovalsViewProps) {
  const t = useTranslations('approvals')
  const queryClient = useQueryClient()

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [applied, setApplied] = useState<PendingFiltersInput>({})
  const [stack, setStack] = useState<Array<string | undefined>>([undefined])
  const [pageIndex, setPageIndex] = useState(0)

  const cursor = stack[pageIndex] ?? undefined

  const query = useQuery({
    queryKey: [...PENDING_QUERY_KEY, applied, cursor ?? null],
    queryFn: async () => {
      const result = await listPendingAction(applied, { cursor })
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

  const hasActiveFilters = draft.search.trim() !== ''

  const [reviewTarget, setReviewTarget] = useState<{
    registration: PendingRegistrationDTO
    mode: 'approve' | 'reject'
  } | null>(null)

  const columns = useMemo(
    () => [
      columnHelper.accessor('full_name', {
        header: t('columns.full_name'),
        cell: (info) => (
          <Link
            href={`/approvals/${info.row.original.id}`}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {info.getValue()}
          </Link>
        ),
      }),
      columnHelper.accessor('email', {
        header: t('columns.email'),
        cell: (info) => (
          <span className="flex flex-wrap items-center gap-2">
            <span className="break-all">{info.getValue()}</span>
            {/* Email already in users — approving would hit ALREADY_EXISTS. */}
            {info.row.original.email_exists_in_users ? (
              <Badge variant="destructive">{t('email_conflict')}</Badge>
            ) : null}
          </span>
        ),
      }),
      columnHelper.accessor((row) => row.contact_type, {
        id: 'contact_type',
        header: t('columns.contact_type'),
        cell: (info) => (info.getValue() ? t(`options.contact_type.${info.getValue()}`) : '—'),
      }),
      columnHelper.accessor((row) => row.role?.name ?? '', {
        id: 'role',
        header: t('columns.proposed_role'),
        cell: (info) =>
          info.getValue() ? (
            <Badge variant="secondary">{info.getValue()}</Badge>
          ) : (
            <Badge variant="outline">{t('detail.role_fallback')}</Badge>
          ),
      }),
      columnHelper.accessor((row) => row.submitted_at, {
        id: 'submitted_at',
        header: t('columns.submitted_at'),
        cell: (info) => formatDate(info.getValue(), locale),
      }),
      columnHelper.display({
        id: 'actions',
        header: '',
        cell: (info) => (
          <div className="flex items-center justify-end gap-1">
            {canApprove ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('actions.approve')}
                className="text-emerald-700 dark:text-emerald-400"
                onClick={() =>
                  setReviewTarget({ registration: info.row.original, mode: 'approve' })
                }
              >
                <Check aria-hidden="true" />
              </Button>
            ) : null}
            {canReject ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('actions.reject')}
                className="text-destructive"
                onClick={() => setReviewTarget({ registration: info.row.original, mode: 'reject' })}
              >
                <X aria-hidden="true" />
              </Button>
            ) : null}
            <Link
              href={`/approvals/${info.row.original.id}`}
              className={buttonVariants({ size: 'icon-sm', variant: 'ghost' })}
              aria-label={t('actions.review')}
            >
              <Eye aria-hidden="true" />
            </Link>
          </div>
        ),
      }),
    ],
    [t, locale, canApprove, canReject]
  )

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <FilterBar
        searchPlaceholder={t('filters.search_placeholder')}
        searchValue={draft.search}
        onSearchChange={(value) => setDraft((prev) => ({ ...prev, search: value }))}
        onSelectChange={() => {}}
        onApply={applyFilters}
        onClear={clearFilters}
        hasActiveFilters={hasActiveFilters}
      />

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

      <ReviewDialog
        registration={reviewTarget?.registration ?? null}
        mode={reviewTarget?.mode ?? 'approve'}
        onOpenChange={(open) => {
          if (!open) setReviewTarget(null)
        }}
        onDone={() => {
          setReviewTarget(null)
          void queryClient.invalidateQueries({ queryKey: PENDING_QUERY_KEY })
        }}
      />
    </div>
  )
}
