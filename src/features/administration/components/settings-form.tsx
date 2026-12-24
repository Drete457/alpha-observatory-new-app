'use client'

import { useEffect, useRef } from 'react'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useTranslations } from 'next-intl'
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
import type { GenericSettingDTO } from '@/types/settings'
import { SETTING_TYPES, upsertGenericSettingSchema } from '../schemas/settings.schema'
import { upsertGenericSettingAction } from '../actions/settings.actions'
import { settingValueToText } from '../lib/display'

interface SettingsFormValues {
  id: string
  type: (typeof SETTING_TYPES)[number]
  value: string
  description: string
}

export interface SettingsFormProps {
  /** null = create mode. */
  row: GenericSettingDTO | null
  onSaved: (row: GenericSettingDTO) => void
  onCancel: () => void
}

export function SettingsForm({ row, onSaved, onCancel }: SettingsFormProps) {
  const t = useTranslations('administration')
  const mode = row ? 'edit' : 'create'

  const form = useForm<SettingsFormValues>({
    resolver: zodResolver(upsertGenericSettingSchema) as unknown as Resolver<SettingsFormValues>,
    defaultValues: {
      id: row?.id ?? '',
      type: row?.type ?? 'string',
      value: row ? settingValueToText(row.value, row.type) : '',
      description: row?.description ?? '',
    },
    mode: 'onSubmit',
  })

  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [])

  const onSubmit = form.handleSubmit(async (values) => {
    const result = await upsertGenericSettingAction(values)
    if (result.success) {
      toast({ title: t(`settings.form.success.${mode}`), description: result.data.id })
      onSaved(result.data)
      return
    }
    const errorKey = `settings.form.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('settings.form.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof SettingsFormValues, {
        message: result.error.message,
      })
    }
  })

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="setting_id">{t('settings.form.fields.id')}</Label>
        <Input
          id="setting_id"
          autoComplete="off"
          placeholder="app_name"
          readOnly={mode === 'edit'}
          aria-invalid={Boolean(form.formState.errors.id)}
          className={mode === 'edit' ? 'bg-muted' : undefined}
          {...form.register('id')}
        />
        {form.formState.errors.id ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.id.message}
          </p>
        ) : null}
        {mode === 'create' ? (
          <p className="text-xs text-muted-foreground">{t('settings.form.id_hint')}</p>
        ) : null}
      </div>

      <Controller
        control={form.control}
        name="type"
        render={({ field: typeField }) => {
          const type = typeField.value
          return (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="setting_type">{t('settings.form.fields.type')}</Label>
                <Select
                  value={type as string}
                  items={SETTING_TYPES.map((value) => ({
                    value,
                    label: t(`settings.form.types.${value}`),
                  }))}
                  onValueChange={(value) => typeField.onChange(String(value))}
                >
                  <SelectTrigger id="setting_type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SETTING_TYPES.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`settings.form.types.${value}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {form.formState.errors.type ? (
                  <p role="alert" className="text-sm text-destructive">
                    {form.formState.errors.type.message}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="setting_value">{t('settings.form.fields.value')}</Label>
                {/* Controller (not watch()) — RegistrationForm precedent: RHF
                    subscription without the memoization warning. */}
                <Controller
                  control={form.control}
                  name="value"
                  render={({ field }) =>
                    type === 'boolean' ? (
                      <Select
                        value={(field.value as string) || null}
                        items={[
                          { value: 'true', label: 'true' },
                          { value: 'false', label: 'false' },
                        ]}
                        onValueChange={(value) => field.onChange(String(value))}
                      >
                        <SelectTrigger id="setting_value" className="w-full">
                          <SelectValue placeholder={t('settings.form.value_placeholder')} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="true">true</SelectItem>
                          <SelectItem value="false">false</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : type === 'json' ? (
                      <Textarea
                        id="setting_value"
                        rows={5}
                        className="font-mono text-xs"
                        placeholder='{"key": "value"}'
                        aria-invalid={Boolean(form.formState.errors.value)}
                        value={field.value as string}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        name={field.name}
                        ref={field.ref}
                      />
                    ) : (
                      <Input
                        id="setting_value"
                        type={type === 'number' ? 'number' : 'text'}
                        step={type === 'number' ? 'any' : undefined}
                        autoComplete="off"
                        aria-invalid={Boolean(form.formState.errors.value)}
                        value={field.value as string}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        name={field.name}
                        ref={field.ref}
                      />
                    )
                  }
                />
                {form.formState.errors.value ? (
                  <p role="alert" className="text-sm text-destructive">
                    {form.formState.errors.value.message}
                  </p>
                ) : null}
              </div>
            </div>
          )
        }}
      />

      <div className="flex flex-col gap-2">
        <Label htmlFor="setting_description">{t('settings.form.fields.description')}</Label>
        <Textarea id="setting_description" rows={2} {...form.register('description')} />
        {form.formState.errors.description ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.description.message}
          </p>
        ) : null}
      </div>

      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={form.formState.isSubmitting}
          onClick={onCancel}
        >
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? t('submitting') : t(`settings.form.submit.${mode}`)}
        </Button>
      </div>
    </form>
  )
}
