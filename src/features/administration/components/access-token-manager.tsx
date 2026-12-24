'use client'

/**
 * External access tokens (Admin). Rendered ONLY on the settings.manage-gated route;
 * every action re-checks server-side. The plaintext token is displayed EXACTLY ONCE
 * in the creation dialog — it is never stored client-side beyond that dialog's state
 * and never appears in the table (only the identifying prefix).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocale, useTranslations } from 'next-intl'
import { useForm, type Resolver } from 'react-hook-form'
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
import { Check, ClipboardList, Copy, KeyRound, Trash2 } from 'lucide-react'
import type { AccessTokenDTO } from '@/types/access-token'
import { formatDate } from '@/features/users/lib/display'
import {
  deleteAccessTokenAction,
  generateAccessTokenAction,
  listAccessTokensAction,
} from '../actions/access-token.actions'
import {
  DEFAULT_TOKEN_TTL_DAYS,
  generateAccessTokenSchema,
  MAX_TOKEN_TTL_DAYS,
  type GenerateAccessTokenInput,
} from '../schemas/access-token.schema'
import { buildAiPrompt } from '../lib/ai-prompt'

const TOKENS_QUERY_KEY = ['access-tokens'] as const

const columnHelper = createTableColumnHelper<AccessTokenDTO>()

interface GenerateFormValues {
  name: string
  description: string
  ttl_days: number
}

function GenerateDialog({
  onOpenChange,
  onCreated,
}: {
  onOpenChange: (open: boolean) => void
  onCreated: () => void
}) {
  const t = useTranslations('administration')
  // Plaintext lives ONLY here, only until the dialog closes (shown once).
  const [createdToken, setCreatedToken] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [promptCopied, setPromptCopied] = useState(false)

  const form = useForm<GenerateFormValues>({
    resolver: zodResolver(generateAccessTokenSchema) as unknown as Resolver<GenerateFormValues>,
    defaultValues: { name: '', description: '', ttl_days: DEFAULT_TOKEN_TTL_DAYS },
    mode: 'onSubmit',
  })

  const setFormReady = (node: HTMLFormElement | null) => {
    node?.setAttribute('data-ready', 'true')
  }

  const submit = form.handleSubmit(async (values) => {
    const result = await generateAccessTokenAction(values as GenerateAccessTokenInput)
    if (result.success) {
      setCreatedToken(result.data.token)
      onCreated()
      return
    }
    const errorKey = `tokens.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('tokens.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof GenerateFormValues, {
        message: result.error.message,
      })
    }
  })

  /**
   * Legacy fallback for NON-SECURE contexts: navigator.clipboard only exists on
   * https:/localhost, and the LAN serves plain HTTP. execCommand('copy') is
   * deprecated but still works there; it must run synchronously inside the click
   * handler (copy-button guide: last resort when the page protocol is not ours
   * to fix). The real fix remains TLS.
   */
  const legacyCopy = (text: string): boolean => {
    const previousFocus = document.activeElement as HTMLElement | null
    const field = Object.assign(document.createElement('textarea'), { value: text })
    field.setAttribute('readonly', '')
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0'
    document.body.append(field)
    field.select()
    try {
      return document.execCommand('copy')
    } finally {
      field.remove()
      // Selecting the temporary field moves focus; restore it (dialog focus trap).
      previousFocus?.focus({ preventScroll: true })
    }
  }

  /** Shared copy path: async clipboard first, synchronous legacy fallback (HTTP LAN). */
  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return legacyCopy(text)
    }
  }

  const copyToken = async () => {
    if (!createdToken) return
    if (await copyText(createdToken)) {
      setCopied(true)
    } else {
      // Both paths failed — the token stays selectable in the <code> block.
      toast({ variant: 'destructive', title: t('tokens.copy_failed') })
    }
  }

  /** Copies the FULL ready-to-paste AI prompt with the token embedded as last line. */
  const copyPrompt = async () => {
    if (!createdToken) return
    const prompt = buildAiPrompt(window.location.origin, createdToken)
    if (await copyText(prompt)) {
      setPromptCopied(true)
    } else {
      toast({ variant: 'destructive', title: t('tokens.generate.prompt_copy_failed') })
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !form.formState.isSubmitting && onOpenChange(next)}>
      <DialogContent showCloseButton={false} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('tokens.generate.title')}</DialogTitle>
          <DialogDescription>
            {createdToken ? t('tokens.generate.created_hint') : t('tokens.generate.description')}
          </DialogDescription>
        </DialogHeader>

        {createdToken ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="created_token">{t('tokens.generate.token_label')}</Label>
              <div className="flex items-start gap-2">
                <code
                  id="created_token"
                  className="block flex-1 break-all rounded-md border bg-muted p-3 font-mono text-xs"
                >
                  {createdToken}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={t('tokens.generate.copy')}
                  onClick={() => void copyToken()}
                >
                  {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                </Button>
              </div>
              <p className="text-sm font-medium text-destructive">
                {t('tokens.generate.show_once_warning')}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              {/* Visible text IS the accessible name (copy-button guide: never add an
                  aria-label that differs from the visible label — it would freeze the
                  name while the feedback text changes to "copied"). */}
              <Button type="button" variant="outline" onClick={() => void copyPrompt()}>
                {promptCopied ? <Check aria-hidden="true" /> : <ClipboardList aria-hidden="true" />}
                {promptCopied
                  ? t('tokens.generate.prompt_copied')
                  : t('tokens.generate.copy_prompt')}
              </Button>
              <p className="text-xs text-muted-foreground">
                {t('tokens.generate.copy_prompt_hint')}
              </p>
            </div>
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t('tokens.generate.done')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form ref={setFormReady} onSubmit={submit} noValidate className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="token_name">{t('tokens.fields.name')}</Label>
              <Input
                id="token_name"
                autoComplete="off"
                placeholder={t('tokens.fields.name_placeholder')}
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
              <Label htmlFor="token_description">{t('tokens.fields.description')}</Label>
              <Input
                id="token_description"
                autoComplete="off"
                placeholder={t('tokens.fields.description_placeholder')}
                aria-invalid={Boolean(form.formState.errors.description)}
                {...form.register('description')}
              />
              {form.formState.errors.description ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.description.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="token_ttl">{t('tokens.fields.ttl_days')}</Label>
              <Input
                id="token_ttl"
                type="number"
                min={1}
                max={MAX_TOKEN_TTL_DAYS}
                aria-invalid={Boolean(form.formState.errors.ttl_days)}
                {...form.register('ttl_days')}
              />
              {form.formState.errors.ttl_days ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.ttl_days.message}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t('tokens.fields.ttl_hint', { max: MAX_TOKEN_TTL_DAYS })}
                </p>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={form.formState.isSubmitting}
              >
                {t('tokens.cancel')}
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                <KeyRound aria-hidden="true" />
                {form.formState.isSubmitting ? t('tokens.generating') : t('tokens.generate.submit')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function AccessTokenManager() {
  const t = useTranslations('administration')
  const locale = useLocale()
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: TOKENS_QUERY_KEY,
    queryFn: async () => {
      const result = await listAccessTokensAction()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
  })

  const rows = useMemo(() => query.data ?? [], [query.data])

  const [generating, setGenerating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<AccessTokenDTO | null>(null)

  const refresh = () => void queryClient.invalidateQueries({ queryKey: TOKENS_QUERY_KEY })

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const result = await deleteAccessTokenAction({ id: deleteTarget.id })
    if (result.success) {
      toast({ title: t('tokens.delete.success'), description: deleteTarget.name })
    } else {
      const errorKey = `tokens.delete.errors.${result.error.code}`
      toast({
        variant: 'destructive',
        title: t.has(errorKey) ? t(errorKey) : t('tokens.delete.errors.generic'),
        description: result.error.message,
      })
    }
    setDeleteTarget(null)
    refresh()
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', { header: t('tokens.columns.name') }),
      columnHelper.accessor('token_prefix', {
        header: t('tokens.columns.token'),
        cell: (info) => <span className="font-mono text-xs">{info.getValue()}…</span>,
      }),
      columnHelper.accessor('description', {
        header: t('tokens.columns.description'),
        cell: (info) => info.getValue() || '—',
      }),
      columnHelper.accessor('expires_at', {
        header: t('tokens.columns.expires_at'),
        cell: (info) => (
          <span className="flex items-center gap-2" title={info.getValue()}>
            {formatDate(info.getValue(), locale)}
            {info.row.original.expired ? (
              <Badge variant="secondary">{t('tokens.expired')}</Badge>
            ) : (
              <Badge>{t('tokens.active')}</Badge>
            )}
          </span>
        ),
      }),
      columnHelper.accessor('last_used_at', {
        header: t('tokens.columns.last_used_at'),
        cell: (info) => (info.getValue() ? formatDate(info.getValue()!, locale) : '—'),
      }),
      columnHelper.accessor('created_at', {
        header: t('tokens.columns.created_at'),
        cell: (info) => (
          <span title={info.getValue()}>
            {formatDate(info.getValue(), locale)}
            {info.row.original.created_by ? ` · ${info.row.original.created_by.full_name}` : ''}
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
              aria-label={t('tokens.actions.delete')}
              className="text-destructive"
              onClick={() => setDeleteTarget(info.row.original)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        ),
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t('tokens.hint')}</p>
        <Button onClick={() => setGenerating(true)}>
          <KeyRound aria-hidden="true" />
          {t('tokens.actions.generate')}
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={rows}
        ariaLabel={t('tokens.title')}
        loading={query.isFetching}
      />

      {generating ? (
        <GenerateDialog
          onOpenChange={(open) => !open && setGenerating(false)}
          onCreated={refresh}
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
