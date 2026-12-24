'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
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
import { toast } from '@/components/ui/use-toast'
import { Plus, Power } from 'lucide-react'
import type { SocialNetworkWithUsage } from '@/types/settings'
import {
  createSocialNetworkAction,
  listSocialNetworksAction,
  setSocialNetworkActiveAction,
} from '../actions/settings.actions'
import { createSocialNetworkSchema } from '../schemas/settings.schema'

const SOCIAL_NETWORKS_QUERY_KEY = ['social-networks'] as const

const columnHelper = createTableColumnHelper<SocialNetworkWithUsage>()

interface SocialNetworkFormValues {
  name: string
  is_active: boolean
}

function CreateSocialNetworkDialog({
  onOpenChange,
  onSaved,
}: {
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const t = useTranslations('administration')
  const form = useForm<SocialNetworkFormValues>({
    resolver: zodResolver(
      createSocialNetworkSchema
    ) as unknown as Resolver<SocialNetworkFormValues>,
    defaultValues: { name: '', is_active: true },
    mode: 'onSubmit',
  })
  // Callback ref (portal commit order): see country-manager for the rationale.
  const setFormReady = (node: HTMLFormElement | null) => {
    node?.setAttribute('data-ready', 'true')
  }

  const submit = form.handleSubmit(async (values) => {
    const result = await createSocialNetworkAction(values)
    if (result.success) {
      toast({ title: t('social_networks.create.success'), description: result.data.name })
      onSaved()
      onOpenChange(false)
      return
    }
    const errorKey = `social_networks.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('social_networks.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof SocialNetworkFormValues, {
        message: result.error.message,
      })
    }
  })

  return (
    <Dialog open onOpenChange={(next) => !form.formState.isSubmitting && onOpenChange(next)}>
      <DialogContent showCloseButton={false} className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('social_networks.create.title')}</DialogTitle>
          <DialogDescription>{t('social_networks.dialog_description')}</DialogDescription>
        </DialogHeader>

        <form ref={setFormReady} onSubmit={submit} noValidate className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="social_network_name">{t('social_networks.fields.name')}</Label>
            <Input
              id="social_network_name"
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
                {t('social_networks.fields.is_active')}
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
              {form.formState.isSubmitting ? t('submitting') : t('social_networks.create.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * APPEND-ONLY catalog manager: create + activate/deactivate. There is deliberately
 * NO delete and NO rename affordance — user_social rows snapshot the platform name,
 * so historical handles keep their meaning forever (product decision).
 */
export function SocialNetworkManager() {
  const t = useTranslations('administration')
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: SOCIAL_NETWORKS_QUERY_KEY,
    queryFn: async () => {
      const result = await listSocialNetworksAction()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
  })

  const rows = useMemo(() => query.data ?? [], [query.data])
  const [createOpen, setCreateOpen] = useState(false)

  const refresh = () => void queryClient.invalidateQueries({ queryKey: SOCIAL_NETWORKS_QUERY_KEY })

  const toggleActive = async (row: SocialNetworkWithUsage) => {
    const result = await setSocialNetworkActiveAction({ id: row.id, is_active: !row.is_active })
    if (result.success) {
      toast({
        title: t(
          row.is_active ? 'social_networks.deactivate.success' : 'social_networks.activate.success'
        ),
        description: row.name,
      })
    } else {
      const errorKey = `social_networks.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('social_networks.errors.generic'),
        description: result.error.message,
      })
    }
    refresh()
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', { header: t('social_networks.columns.name') }),
      columnHelper.accessor('is_active', {
        id: 'is_active',
        header: t('social_networks.columns.status'),
        cell: (info) =>
          info.getValue() ? (
            <Badge>{t('social_networks.active')}</Badge>
          ) : (
            <Badge variant="secondary">{t('social_networks.inactive')}</Badge>
          ),
      }),
      columnHelper.accessor('users_count', {
        id: 'users_count',
        header: t('social_networks.columns.usage'),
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
              aria-label={
                info.row.original.is_active
                  ? t('social_networks.actions.deactivate')
                  : t('social_networks.actions.activate')
              }
              onClick={() => toggleActive(info.row.original)}
            >
              <Power aria-hidden="true" />
            </Button>
          </div>
        ),
      }),
    ],
    [t] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t('social_networks.hint')}</p>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus aria-hidden="true" />
          {t('social_networks.actions.create')}
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={rows}
        ariaLabel={t('social_networks.title')}
        loading={query.isFetching}
      />

      {createOpen ? (
        <CreateSocialNetworkDialog
          onOpenChange={(open) => !open && setCreateOpen(false)}
          onSaved={refresh}
        />
      ) : null}
    </div>
  )
}
