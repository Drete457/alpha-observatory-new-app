'use client'

/**
 * The avatar section lives in the shared AvatarEditor (also used by the users edit
 * form); this form only wires it to the self-service profile actions.
 */
import { useEffect, useRef } from 'react'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useTranslations } from 'next-intl'
import { useRouter } from '@/i18n/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from '@/components/ui/use-toast'
import { AvatarEditor } from '@/components/shared/AvatarEditor'
import { SocialNetworksField } from '@/components/shared/SocialNetworksField'
import type { SocialFormEntry } from '@/types/social'
import {
  CONTACT_TYPE_VALUES,
  GENDER_VALUES,
  GROUP_AGE_VALUES,
} from '@/features/registration/schemas/registration.schema'
import {
  removeMyAvatarAction,
  updateMyAvatarAction,
  updateMyProfileAction,
} from '../actions/profile.actions'
import { profileUpdateSchema, type ProfileFormOptions } from '../schemas/profile.schema'

/** base-ui Select forbids '' as an item value — sentinel for "unset/clear". */
const NONE = '__none__'

const formFields = {
  gender: GENDER_VALUES,
  group_age: GROUP_AGE_VALUES,
  contact_type: CONTACT_TYPE_VALUES,
} as const

type EnumField = keyof typeof formFields

export interface ProfileFormValues {
  full_name: string
  country_id: string
  local_hour: string
  media_contacted: string
  first_activity_date: string
  gender: string
  group_age: string
  occupation: string
  contact_type: string
  social: SocialFormEntry[]
}

export interface ProfileFormProps {
  initial: ProfileFormValues
  options: ProfileFormOptions
  /** users.image as stored (absolute OAuth URL or /uploads/avatars/… path); null = none. */
  image: string | null
}

export function ProfileForm({ initial, options, image }: ProfileFormProps) {
  const t = useTranslations('profile')
  const tu = useTranslations('users')
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [])

  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileUpdateSchema) as unknown as Resolver<ProfileFormValues>,
    defaultValues: initial,
    mode: 'onSubmit',
  })

  const onSubmit = form.handleSubmit(async (values) => {
    // zodResolver output = NORMALIZED payload (''→null, CSV→array, date→ISO); the
    // profile schema is strict — nothing else can be in here (id included: derived
    // server-side from the session, never sent by the client).
    const result = await updateMyProfileAction(values)
    if (result.success) {
      toast({ title: t('form.success'), description: result.data.full_name })
      router.refresh()
      return
    }

    const errorKey = `errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof ProfileFormValues, {
        message: result.error.message,
      })
    }
  })

  const renderText = (
    name: keyof ProfileFormValues,
    opts?: { type?: string; autoComplete?: string; placeholder?: string }
  ) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={name}>{tu(`form.fields.${name}`)}</Label>
      <Input
        id={name}
        type={opts?.type ?? 'text'}
        autoComplete={opts?.autoComplete}
        placeholder={opts?.placeholder}
        aria-invalid={Boolean(form.formState.errors[name])}
        {...form.register(name)}
      />
      {form.formState.errors[name] ? (
        <p role="alert" className="text-sm text-destructive">
          {form.formState.errors[name].message}
        </p>
      ) : null}
    </div>
  )

  const renderSelect = (
    name: 'country_id' | EnumField,
    items: Array<{ value: string; label: string }>
  ) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={name}>{tu(`form.fields.${name}`)}</Label>
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => {
          // Every profile select is optional → the clear sentinel is always offered.
          const selectItems = [{ value: NONE, label: tu('form.none') }, ...items]
          return (
            <Select
              value={(field.value as string) || null}
              items={selectItems}
              onValueChange={(value) => {
                field.onChange(value === null || value === NONE ? '' : String(value))
              }}
            >
              <SelectTrigger id={name} className="w-full">
                <SelectValue placeholder={tu('form.placeholder')} />
              </SelectTrigger>
              <SelectContent>
                {selectItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }}
      />
      {form.formState.errors[name] ? (
        <p role="alert" className="text-sm text-destructive">
          {form.formState.errors[name].message}
        </p>
      ) : null}
    </div>
  )

  const renderEnum = (name: EnumField) =>
    renderSelect(
      name,
      // Same option lists/labels as the users form (canonical enum values).
      formFields[name].map((value) => ({
        value,
        label: tu(`form.options.${name}.${value}`),
      }))
    )

  return (
    <div className="flex flex-col gap-6">
      {/* Avatar — explicit Upload/Remove actions only (shared editor). */}
      <AvatarEditor image={image} onUpload={updateMyAvatarAction} onRemove={removeMyAvatarAction} />

      {/* Self-edit fields. role/status/email are read-only, rendered by the page —
          absent from this form by design. */}
      <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
        <div className="grid gap-5 sm:grid-cols-2">
          {renderText('full_name', { autoComplete: 'name' })}
          {renderSelect(
            'country_id',
            options.countries.map((c) => ({ value: c.id, label: c.name }))
          )}
          {renderText('local_hour')}
          {renderText('first_activity_date', { type: 'date' })}
          {renderEnum('gender')}
          {renderEnum('group_age')}
          {renderEnum('contact_type')}
          {renderText('occupation', { autoComplete: 'organization-title' })}
          <div className="flex flex-col gap-2">
            <Label htmlFor="media_contacted">{tu('form.fields.media_contacted')}</Label>
            <Input
              id="media_contacted"
              placeholder={tu('form.placeholder_media')}
              aria-invalid={Boolean(form.formState.errors.media_contacted)}
              {...form.register('media_contacted')}
            />
            <p className="text-xs text-muted-foreground">{tu('form.media_hint')}</p>
            {form.formState.errors.media_contacted ? (
              <p role="alert" className="text-sm text-destructive">
                {form.formState.errors.media_contacted.message}
              </p>
            ) : null}
          </div>
        </div>

        {/* Social networks — same shared field as the users form (self subset). */}
        <Controller
          control={form.control}
          name="social"
          render={({ field }) => (
            <SocialNetworksField
              networks={options.socialNetworks}
              value={field.value ?? []}
              onChange={field.onChange}
              invalid={Boolean(form.formState.errors.social)}
              idPrefix="profile_social"
            />
          )}
        />
        {form.formState.errors.social ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.social.message}
          </p>
        ) : null}

        <div className="flex items-center gap-2">
          <Button type="submit" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? t('form.submitting') : tu('form.submit_edit')}
          </Button>
        </div>
      </form>
    </div>
  )
}
