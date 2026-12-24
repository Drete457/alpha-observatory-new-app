'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { createTableColumnHelper, DataTable } from '@/components/shared/DataTable'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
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
import { toast } from '@/components/ui/use-toast'
import { Pencil, Plus, Power, Trash2 } from 'lucide-react'
import type { CountryWithUsage } from '@/types/settings'
import {
  createCountryAction,
  deleteCountryAction,
  listCountriesAction,
  updateCountryAction,
} from '../actions/settings.actions'
import { createCountrySchema, updateCountrySchema } from '../schemas/settings.schema'

const COUNTRIES_QUERY_KEY = ['countries'] as const

const columnHelper = createTableColumnHelper<CountryWithUsage>()

interface CountryFormValues {
  name: string
  code: string
  timezone: string
  is_active: boolean
}

function CountryDialog({
  mode,
  row,
  onOpenChange,
  onSaved,
}: {
  mode: 'create' | 'edit'
  row: CountryWithUsage | null
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const t = useTranslations('administration')
  const schema = mode === 'edit' ? updateCountrySchema.omit({ id: true }) : createCountrySchema
  const form = useForm<CountryFormValues>({
    resolver: zodResolver(schema) as unknown as Resolver<CountryFormValues>,
    defaultValues: {
      name: row?.name ?? '',
      code: row?.code ?? '',
      timezone: row?.timezone ?? 'Europe/Lisbon',
      is_active: row?.is_active ?? true,
    },
    mode: 'onSubmit',
  })
  // Hydration marker: callback ref, NOT useEffect+useRef. The base-ui dialog portal
  // can commit the <form> AFTER this component's passive effects run (ref still null
  // inside the effect → marker never set → e2e wait timed out). A callback ref fires
  // exactly when the node attaches, regardless of portal commit order.
  const setFormReady = (node: HTMLFormElement | null) => {
    node?.setAttribute('data-ready', 'true')
  }

  const submit = form.handleSubmit(async (values) => {
    const payload = mode === 'edit' && row ? { id: row.id, ...values } : values
    const result =
      mode === 'edit' ? await updateCountryAction(payload) : await createCountryAction(payload)

    if (result.success) {
      toast({
        title: t(mode === 'edit' ? 'countries.edit.success' : 'countries.create.success'),
        description: result.data.name,
      })
      onSaved()
      onOpenChange(false)
      return
    }
    const errorKey = `countries.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('countries.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof CountryFormValues, {
        message: result.error.message,
      })
    }
  })

  return (
    <Dialog open onOpenChange={(next) => !form.formState.isSubmitting && onOpenChange(next)}>
      <DialogContent showCloseButton={false} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t(mode === 'edit' ? 'countries.edit.title' : 'countries.create.title')}
          </DialogTitle>
          <DialogDescription>{t('countries.dialog.description')}</DialogDescription>
        </DialogHeader>

        <form ref={setFormReady} onSubmit={submit} noValidate className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_96px]">
            <div className="flex flex-col gap-2">
              <Label htmlFor="country_name">{t('countries.fields.name')}</Label>
              <Input
                id="country_name"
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
              <Label htmlFor="country_code">{t('countries.fields.code')}</Label>
              <Input
                id="country_code"
                autoComplete="off"
                maxLength={2}
                className="uppercase"
                aria-invalid={Boolean(form.formState.errors.code)}
                {...form.register('code')}
              />
              {form.formState.errors.code ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.code.message}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="country_timezone">{t('countries.fields.timezone')}</Label>
            <Input
              id="country_timezone"
              autoComplete="off"
              placeholder="Europe/Lisbon"
              aria-invalid={Boolean(form.formState.errors.timezone)}
              {...form.register('timezone')}
            />
            {form.formState.errors.timezone ? (
              <p role="alert" className="text-sm text-destructive">
                {form.formState.errors.timezone.message}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">{t('countries.fields.timezone_hint')}</p>
          </div>

          <Controller
            control={form.control}
            name="is_active"
            render={({ field }) => (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={Boolean(field.value)}
                  onChange={(event) => field.onChange(event.target.checked)}
                />
                {t('countries.fields.is_active')}
              </label>
            )}
          />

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
                : t(mode === 'edit' ? 'countries.edit.confirm' : 'countries.create.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const COUNTRIES_PAGE_SIZE = 25

export function CountryManager() {
  const t = useTranslations('administration')
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: COUNTRIES_QUERY_KEY,
    queryFn: async () => {
      const result = await listCountriesAction()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
  })

  const allRows = useMemo(() => query.data ?? [], [query.data])

  // 200+ countries: client-side search + 25-row pages (the list action already
  // returns the full reference set with usage counts — no extra round-trips).
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const filtered = needle
      ? allRows.filter(
          (c) =>
            c.name.toLowerCase().includes(needle) ||
            c.code.toLowerCase().includes(needle) ||
            c.timezone.toLowerCase().includes(needle)
        )
      : allRows
    const start = page * COUNTRIES_PAGE_SIZE
    return filtered.slice(start, start + COUNTRIES_PAGE_SIZE)
  }, [allRows, search, page])

  const totalFiltered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return allRows.length
    return allRows.filter(
      (c) =>
        c.name.toLowerCase().includes(needle) ||
        c.code.toLowerCase().includes(needle) ||
        c.timezone.toLowerCase().includes(needle)
    ).length
  }, [allRows, search])

  const hasNextPage = (page + 1) * COUNTRIES_PAGE_SIZE < totalFiltered
  const hasPreviousPage = page > 0

  const [dialog, setDialog] = useState<{
    mode: 'create' | 'edit'
    row: CountryWithUsage | null
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CountryWithUsage | null>(null)

  const refresh = () => void queryClient.invalidateQueries({ queryKey: COUNTRIES_QUERY_KEY })

  const toggleActive = async (row: CountryWithUsage) => {
    const result = await updateCountryAction({
      id: row.id,
      name: row.name,
      code: row.code,
      timezone: row.timezone,
      is_active: !row.is_active,
    })
    if (result.success) {
      toast({
        title: t(row.is_active ? 'countries.deactivate.success' : 'countries.activate.success'),
        description: row.name,
      })
    } else {
      const errorKey = `countries.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('countries.errors.generic'),
        description: result.error.message,
      })
    }
    refresh()
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const result = await deleteCountryAction({ id: deleteTarget.id })
    if (result.success) {
      toast({ title: t('countries.delete.success'), description: deleteTarget.name })
    } else {
      const errorKey = `countries.delete.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('countries.delete.errors.generic'),
        description: result.error.message,
      })
    }
    setDeleteTarget(null)
    refresh()
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', { header: t('countries.columns.name') }),
      columnHelper.accessor('code', {
        header: t('countries.columns.code'),
        cell: (info) => <span className="font-mono text-xs">{info.getValue()}</span>,
      }),
      columnHelper.accessor('timezone', {
        header: t('countries.columns.timezone'),
      }),
      columnHelper.accessor('is_active', {
        id: 'is_active',
        header: t('countries.columns.status'),
        cell: (info) =>
          info.getValue() ? (
            <Badge>{t('countries.active')}</Badge>
          ) : (
            <Badge variant="secondary">{t('countries.inactive')}</Badge>
          ),
      }),
      columnHelper.accessor('users_count', {
        id: 'users_count',
        header: t('countries.columns.usage'),
        cell: (info) => String(info.getValue()),
      }),
      columnHelper.display({
        id: 'actions',
        header: '',
        cell: (info) => (
          <div className="flex items-center justify-end gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('countries.actions.edit')}
              onClick={() => setDialog({ mode: 'edit', row: info.row.original })}
            >
              <Pencil aria-hidden="true" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={
                info.row.original.is_active
                  ? t('countries.actions.deactivate')
                  : t('countries.actions.activate')
              }
              onClick={() => toggleActive(info.row.original)}
            >
              <Power aria-hidden="true" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('countries.actions.delete')}
              className="text-destructive"
              onClick={() => setDeleteTarget(info.row.original)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        ),
      }),
    ],
    // toggleActive/refresh close over stable refs (queryClient) — same stance as the
    // types manager (DataTable re-renders when rows change anyway).
    [t, refresh] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t('countries.hint')}</p>
        <Button onClick={() => setDialog({ mode: 'create', row: null })}>
          <Plus aria-hidden="true" />
          {t('countries.actions.create')}
        </Button>
      </div>

      <div className="flex max-w-sm flex-col gap-1">
        <Label htmlFor="country_search" className="sr-only">
          {t('countries.search_label')}
        </Label>
        <Input
          id="country_search"
          type="search"
          autoComplete="off"
          placeholder={t('countries.search_placeholder')}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setPage(0)
          }}
        />
      </div>

      <DataTable
        columns={columns}
        data={rows}
        ariaLabel={t('countries.title')}
        loading={query.isFetching}
        hasNextPage={hasNextPage}
        hasPreviousPage={hasPreviousPage}
        onNextPage={() => setPage((p) => p + 1)}
        onPreviousPage={() => setPage((p) => Math.max(0, p - 1))}
        pageNumber={page + 1}
      />

      {dialog ? (
        <CountryDialog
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
        entityName={deleteTarget ? `${deleteTarget.name} (${deleteTarget.users_count})` : ''}
        onConfirm={confirmDelete}
      />
    </div>
  )
}
