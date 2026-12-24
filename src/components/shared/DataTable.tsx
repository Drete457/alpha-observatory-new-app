'use client'

import * as React from 'react'
import {
  createColumnHelper,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
} from '@tanstack/react-table'
import { useTranslations } from 'next-intl'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Loader2 } from 'lucide-react'

/**
 * The stable feature registration for shared tables. Consumers MUST build columns with
 * `createTableColumnHelper<T>()` (below) so the phantom feature type matches exactly —
 * v9 types columns against the features object, and a fresh tableFeatures({}) elsewhere
 * instantiates an incompatible (though structurally identical) feature type.
 */
export const dataTableFeatures = tableFeatures({})

/** Column helper bound to this table's feature set (v9 createColumnHelper). */
export function createTableColumnHelper<T extends RowData>() {
  return createColumnHelper<typeof dataTableFeatures, T>()
}

export interface DataTableProps<T extends RowData> {
  /** Columns built with createTableColumnHelper<T>() (value type is the helper's own). */
  // The permissive TValue mirrors TanStack's own helper.columns signature
  // (`Array<ColumnDef<TFeatures, TData, any>>` in table-core columnHelper.d.ts): accessor
  // columns carry heterogeneous value types that only unify under `any`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<typeof dataTableFeatures, T, any>[]
  data: T[]
  /** Accessible name for the scroll region + empty/loading semantics. */
  ariaLabel: string
  loading?: boolean
  hasNextPage?: boolean
  hasPreviousPage?: boolean
  onNextPage?: () => void
  onPreviousPage?: () => void
  /** 1-based current page number (cursor pagination keeps a client-side page stack). */
  pageNumber?: number
  /** Extra class on the outer card. */
  className?: string
}

export function DataTable<T extends RowData>({
  columns,
  data,
  ariaLabel,
  loading = false,
  hasNextPage = false,
  hasPreviousPage = false,
  onNextPage,
  onPreviousPage,
  pageNumber,
  className,
}: DataTableProps<T>) {
  const t = useTranslations('table')
  // Module-scope `features`; data/columns identity is caller-controlled (server state or
  // stable props) so row models are not rebuilt per render (v9 stable-input rule).
  const table = useTable({ features: dataTableFeatures, columns, data })

  return (
    <div className={className}>
      <div
        tabIndex={0}
        role="region"
        aria-label={ariaLabel}
        className="relative w-full overflow-auto rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Table className="[&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10 [&_thead]:bg-background">
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id}>
                    {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="h-24 text-center text-muted-foreground"
                >
                  {loading ? t('loading') : t('empty')}
                </TableCell>
              </TableRow>
            ) : (
              table.getRowModel().rows.map((row) => (
                <TableRow key={row.id} data-state={loading ? 'loading' : undefined}>
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id}>
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {loading && data.length > 0 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/60"
          >
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>

      {(onNextPage || onPreviousPage) && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!hasPreviousPage || loading}
            onClick={onPreviousPage}
          >
            {t('previous')}
          </Button>
          {/* Page position sits BETWEEN the two buttons (Previous · Page N · Next).
              Cursor pagination has no total count, so "hasNextPage === false" is
              surfaced as an explicit "Last page" marker, not just a dead button. */}
          <p aria-live="polite" className="px-1 text-sm text-muted-foreground">
            {pageNumber !== undefined ? t('page_indicator', { page: pageNumber }) : null}
            {!hasNextPage && !loading && data.length > 0 ? (
              <span className="ml-2 font-medium text-foreground">{t('last_page')}</span>
            ) : null}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!hasNextPage || loading}
            onClick={onNextPage}
          >
            {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            {t('next')}
          </Button>
        </div>
      )}
    </div>
  )
}
