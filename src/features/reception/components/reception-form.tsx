'use client'

/**
 * No edit/delete affordances anywhere: entries are immutable event records (D5).
 */
import { useEffect, useRef } from 'react'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useTranslations } from 'next-intl'
import { useRouter } from '@/i18n/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from '@/components/ui/use-toast'
import { createReceptionEntrySchema, type ReceptionFormOptions } from '../schemas/reception.schema'
import { createReceptionEntryAction } from '../actions/reception.actions'
import { nowDateTimeLocalValue } from '../lib/display'

interface ReceptionFormValues {
  entry_date: string
  user_id: string
  visitor_name: string
  purpose: string
  notes: string
}

function defaultValues(): ReceptionFormValues {
  return {
    entry_date: nowDateTimeLocalValue(),
    user_id: '',
    visitor_name: '',
    purpose: '',
    notes: '',
  }
}

export interface ReceptionFormProps {
  options: ReceptionFormOptions
}

export function ReceptionForm({ options }: ReceptionFormProps) {
  const t = useTranslations('reception')
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [])

  const form = useForm<ReceptionFormValues>({
    resolver: zodResolver(createReceptionEntrySchema) as unknown as Resolver<ReceptionFormValues>,
    defaultValues: defaultValues(),
    mode: 'onSubmit',
  })

  const onSubmit = form.handleSubmit(async (values) => {
    const result = await createReceptionEntryAction(values)

    if (result.success) {
      const label = result.data.user?.full_name || result.data.visitor_name || result.data.id
      toast({ title: t('form.success.create'), description: label })
      router.push('/reception')
      return
    }

    const errorKey = `form.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('form.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof ReceptionFormValues, {
        message: result.error.message,
      })
    }
  })

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="entry_date">{t('form.fields.entry_date')}</Label>
          <Input
            id="entry_date"
            type="datetime-local"
            aria-invalid={Boolean(form.formState.errors.entry_date)}
            {...form.register('entry_date')}
          />
          {form.formState.errors.entry_date ? (
            <p role="alert" className="text-sm text-destructive">
              {form.formState.errors.entry_date.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="reception_user">{t('form.fields.user_id')}</Label>
          <Controller
            control={form.control}
            name="user_id"
            render={({ field }) => (
              <Select
                value={(field.value as string) || null}
                items={[
                  { value: '__none__', label: t('form.placeholder') },
                  ...options.users.map((option) => ({
                    value: option.id,
                    label: option.full_name,
                  })),
                ]}
                onValueChange={(value) =>
                  field.onChange(value === null || value === '__none__' ? '' : String(value))
                }
              >
                <SelectTrigger id="reception_user" className="w-full">
                  <SelectValue placeholder={t('form.placeholder')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">{t('form.placeholder')}</SelectItem>
                  {options.users.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.full_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          {form.formState.errors.user_id ? (
            <p role="alert" className="text-sm text-destructive">
              {form.formState.errors.user_id.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="visitor_name">{t('form.fields.visitor_name')}</Label>
          <Input
            id="visitor_name"
            autoComplete="off"
            placeholder={t('form.fields.visitor_name_placeholder')}
            aria-invalid={Boolean(form.formState.errors.visitor_name)}
            {...form.register('visitor_name')}
          />
          {form.formState.errors.visitor_name ? (
            <p role="alert" className="text-sm text-destructive">
              {form.formState.errors.visitor_name.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="purpose">{t('form.fields.purpose')}</Label>
          <Input id="purpose" autoComplete="off" {...form.register('purpose')} />
          {form.formState.errors.purpose ? (
            <p role="alert" className="text-sm text-destructive">
              {form.formState.errors.purpose.message}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="notes">{t('form.fields.notes')}</Label>
        <Textarea id="notes" rows={3} {...form.register('notes')} />
        {form.formState.errors.notes ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.notes.message}
          </p>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">{t('form.identity_hint')}</p>

      <div className="flex items-center gap-2">
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {t('form.submit')}
        </Button>
        <Button type="button" variant="outline" onClick={() => router.push('/reception')}>
          {t('actions.back_to_log')}
        </Button>
      </div>
    </form>
  )
}
