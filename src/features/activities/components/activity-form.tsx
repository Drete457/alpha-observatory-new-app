'use client'

/**
 * Zero business logic here: guards (unknown/inactive type, not-found) live in the
 * service and surface as ActionResult errors → field errors + destructive toast.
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
import { createActivityAction, updateActivityAction } from '../actions/activity.actions'
import {
  createActivitySchema,
  updateActivitySchema,
  type ActivityFormOptions,
} from '../schemas/activity.schema'

interface ActivityFormValues {
  activity_type_id: string
  activity_date: string
  title: string
  notes: string
}

const EMPTY_VALUES: ActivityFormValues = {
  activity_type_id: '',
  activity_date: '',
  title: '',
  notes: '',
}

export interface ActivityFormProps {
  mode: 'create' | 'edit'
  /** Required in edit mode (updateActivitySchema.id). */
  activityId?: string
  options: ActivityFormOptions
  /** Edit pre-fill (dtoToActivityFormValues output); create starts empty. */
  initialValues?: Partial<ActivityFormValues>
}

export function ActivityForm({ mode, activityId, options, initialValues }: ActivityFormProps) {
  const t = useTranslations('activities')
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [])

  // Edit resolver WITHOUT `id` (see header comment); server still validates the FULL
  // schema (single-source rule kept).
  const schema = mode === 'edit' ? updateActivitySchema.omit({ id: true }) : createActivitySchema
  const form = useForm<ActivityFormValues>({
    resolver: zodResolver(schema) as unknown as Resolver<ActivityFormValues>,
    defaultValues: { ...EMPTY_VALUES, ...initialValues },
    mode: 'onSubmit',
  })

  const onSubmit = form.handleSubmit(async (values) => {
    const raw = mode === 'edit' ? { ...values, id: activityId } : values
    const result =
      mode === 'edit' ? await updateActivityAction(raw) : await createActivityAction(raw)

    if (result.success) {
      toast({
        title: t(mode === 'edit' ? 'form.success.edit' : 'form.success.create'),
        description: result.data.title,
      })
      router.push(`/activities/${result.data.id}`)
      return
    }

    const errorKey = `form.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('form.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof ActivityFormValues, {
        message: result.error.message,
      })
    }
  })

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="activity_type_id">{t('form.fields.activity_type_id')}</Label>
          <Controller
            control={form.control}
            name="activity_type_id"
            render={({ field }) => (
              <Select
                value={(field.value as string) || null}
                items={options.activityTypes.map((option) => ({
                  value: option.id,
                  label: option.name,
                }))}
                onValueChange={(value) => field.onChange(value === null ? '' : String(value))}
              >
                <SelectTrigger id="activity_type_id" className="w-full">
                  <SelectValue placeholder={t('form.placeholder')} />
                </SelectTrigger>
                <SelectContent>
                  {options.activityTypes.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          {form.formState.errors.activity_type_id ? (
            <p role="alert" className="text-sm text-destructive">
              {form.formState.errors.activity_type_id.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="activity_date">{t('form.fields.activity_date')}</Label>
          <Input
            id="activity_date"
            type="date"
            aria-invalid={Boolean(form.formState.errors.activity_date)}
            {...form.register('activity_date')}
          />
          {form.formState.errors.activity_date ? (
            <p role="alert" className="text-sm text-destructive">
              {form.formState.errors.activity_date.message}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="title">{t('form.fields.title')}</Label>
        <Input
          id="title"
          autoComplete="off"
          aria-invalid={Boolean(form.formState.errors.title)}
          {...form.register('title')}
        />
        {form.formState.errors.title ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.title.message}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="notes">{t('form.fields.notes')}</Label>
        <Textarea
          id="notes"
          rows={4}
          aria-invalid={Boolean(form.formState.errors.notes)}
          {...form.register('notes')}
        />
        {form.formState.errors.notes ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.notes.message}
          </p>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting
            ? t('form.submitting')
            : t(mode === 'edit' ? 'form.submit_edit' : 'form.submit_create')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={form.formState.isSubmitting}
          onClick={() =>
            router.push(mode === 'edit' && activityId ? `/activities/${activityId}` : '/activities')
          }
        >
          {t('form.cancel')}
        </Button>
      </div>
    </form>
  )
}
