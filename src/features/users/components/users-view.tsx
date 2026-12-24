'use client'

/**
 * CSV export (deliverable 4) links to GET /api/export/users carrying the CURRENT
 * APPLIED filters — a plain browser navigation so the download attribute works; the
 * route re-authorization is server-side (users.read + exports.csv).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { FILTER_NONE, FilterBar, type FilterSelectConfig } from '@/components/shared/FilterBar'
import { Button, buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Link } from '@/i18n/navigation'
import { Download, Pencil, Plus, Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { PaginatedResponse } from '@/types/api'
import type { UserDTO } from '@/types/user'
import { UserAvatar } from '@/components/shared/UserAvatar'
import { listUsersAction } from '../actions/users.actions'
import type { UserFiltersInput } from '../schemas/user.schema'
import { formatDate } from '../lib/display'
import { UserDeleteDialog } from './user-delete-dialog'

const USERS_QUERY_KEY = ['users'] as const

/** Filter shape shared by FilterBar draft state and the query key (all strings). */
/** Draft values are plain strings; `status` is narrowed against the enum on apply. */
type FiltersDraft = Record<'search' | 'status' | 'role_id' | 'country_id', string>

const EMPTY_DRAFT: FiltersDraft = {
  search: '',
  status: FILTER_NONE,
  role_id: FILTER_NONE,
  country_id: FILTER_NONE,
}

function draftToFilters(draft: FiltersDraft): UserFiltersInput {
  return {
    ...(draft.search.trim() ? { search: draft.search.trim() } : {}),
    // FILTER_NONE maps to "no filter"; the server re-validates any other value.
    ...(draft.status !== FILTER_NONE ? { status: draft.status as UserFiltersInput['status'] } : {}),
    ...(draft.role_id !== FILTER_NONE ? { role_id: draft.role_id } : {}),
    ...(draft.country_id !== FILTER_NONE ? { country_id: draft.country_id } : {}),
  }
}

function filtersToParams(filters: UserFiltersInput): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

const columnHelper = createTableColumnHelper<UserDTO>()

export interface UsersViewProps {
  initialPage: PaginatedResponse<UserDTO>
  canWrite: boolean
  canDelete: boolean
  canExport: boolean
  locale: string
  roleOptions: Array<{ id: string; name: string }>
  countryOptions: Array<{ id: string; name: string; code: string }>
}

export function UsersView({
  initialPage,
  canWrite,
  canDelete,
  canExport,
  locale,
  roleOptions,
  countryOptions,
}: UsersViewProps) {
  const t = useTranslations('users')
  const queryClient = useQueryClient()

  // draft = what the user is editing in the bar; applied = what the query uses.
  const [draft, setDraft] = useState<FiltersDraft>(EMPTY_DRAFT)
  const [applied, setApplied] = useState<UserFiltersInput>({})
  // Cursor history: stack[0]=undefined (first page); stack[i]=cursor of page i.
  // pageIndex is STATE (never a ref accessed during render — react-hooks/refs rule).
  const [stack, setStack] = useState<Array<string | undefined>>([undefined])
  const [pageIndex, setPageIndex] = useState(0)

  const cursor = stack[pageIndex] ?? undefined

  const query = useQuery({
    queryKey: [...USERS_QUERY_KEY, applied, cursor ?? null],
    queryFn: async () => {
      const result = await listUsersAction(applied, { cursor })
      if (!result.success) {
        throw new Error(result.error.message)
      }
      return result.data
    },
    initialData:
      cursor === undefined && Object.keys(applied).length === 0 ? initialPage : undefined,
  })

  const page = query.data

  // Plain handlers (React Compiler memoizes automatically; no manual dep risk).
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
    // Append only the FIRST time a forward page is visited (back→next reuses it).
    setStack((prev) => (prev.length > pageIndex + 1 ? prev : [...prev, nextCursor]))
    setPageIndex((i) => i + 1)
  }

  const goPrevious = () => {
    setPageIndex((i) => Math.max(0, i - 1))
  }

  const hasActiveFilters =
    draft.search.trim() !== '' ||
    draft.status !== FILTER_NONE ||
    draft.role_id !== FILTER_NONE ||
    draft.country_id !== FILTER_NONE

  const selects: FilterSelectConfig[] = useMemo(
    () => [
      {
        id: 'status',
        label: t('filters.status'),
        value: draft.status,
        options: ['active', 'inactive', 'suspended'].map((value) => ({
          value,
          label: t(`status.${value}`),
        })),
      },
      {
        id: 'role_id',
        label: t('filters.role'),
        value: draft.role_id,
        options: roleOptions.map((r) => ({ value: r.id, label: r.name })),
      },
      {
        id: 'country_id',
        label: t('filters.country'),
        value: draft.country_id,
        options: countryOptions.map((c) => ({ value: c.id, label: c.name })),
      },
    ],
    [t, draft, roleOptions, countryOptions]
  )

  const exportHref = `/api/export/users${filtersToParams(applied)}`

  const [deleteTarget, setDeleteTarget] = useState<UserDTO | null>(null)

  const columns = useMemo(
    () => [
      columnHelper.accessor('full_name', {
        header: t('columns.full_name'),
        cell: (info) => (
          <span className="flex items-center gap-2">
            {/* Small read-only photo (initials fallback); decorative — the name
                link beside it carries the accessible text. */}
            <UserAvatar image={info.row.original.image} name={info.getValue()} className="size-6" />
            <Link
              href={`/users/${info.row.original.id}`}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              {info.getValue()}
            </Link>
          </span>
        ),
      }),
      columnHelper.accessor('email', { header: t('columns.email') }),
      columnHelper.accessor((row) => row.role.name, {
        id: 'role',
        header: t('columns.role'),
      }),
      columnHelper.accessor((row) => row.status, {
        id: 'status',
        header: t('columns.status'),
        cell: (info) => (
          <Badge
            variant={
              info.getValue() === 'active'
                ? 'default'
                : info.getValue() === 'suspended'
                  ? 'destructive'
                  : 'secondary'
            }
          >
            {t(`status.${info.getValue()}`)}
          </Badge>
        ),
      }),
      columnHelper.accessor((row) => row.country?.name ?? '', {
        id: 'country',
        header: t('columns.country'),
      }),
      columnHelper.accessor((row) => row.followed_by?.full_name ?? '', {
        id: 'followed_by',
        header: t('columns.followed_by'),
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
              // Navigation styled as a button: plain anchor + buttonVariants (keeps the
              // link role; Button render={<a/> would force role=button / base-ui warning).
              <Link
                href={`/users/${info.row.original.id}/edit`}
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterBar
          searchPlaceholder={t('filters.search_placeholder')}
          searchValue={draft.search}
          onSearchChange={(value) => setDraft((prev) => ({ ...prev, search: value }))}
          selects={selects}
          onSelectChange={(id, value) => setDraft((prev) => ({ ...prev, [id]: value }))}
          onApply={applyFilters}
          onClear={clearFilters}
          hasActiveFilters={hasActiveFilters}
        />
        <div className="flex items-center gap-2">
          {/* Cosmetic gate — the export ROUTE re-checks users.read + exports.csv itself. */}
          {canExport ? (
            <a href={exportHref} download className={buttonVariants({ variant: 'outline' })}>
              <Download aria-hidden="true" />
              {t('actions.export')}
            </a>
          ) : null}
          {canWrite ? (
            <Link href="/users/new" className={buttonVariants()}>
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

      <UserDeleteDialog
        user={deleteTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        onDeleted={() => {
          setDeleteTarget(null)
          void queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY })
        }}
      />
    </div>
  )
}
