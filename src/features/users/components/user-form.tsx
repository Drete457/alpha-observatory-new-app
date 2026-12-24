'use client'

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
  createUserAction,
  removeUserAvatarAction,
  updateUserAction,
  updateUserAvatarAction,
} from '../actions/users.actions'
import {
  createUserSchema,
  updateUserSchema,
  USER_STATUS_VALUES,
  type UserFormOptions,
} from '../schemas/user.schema'
import type { UserFormInitialValues } from '../lib/display'

/** base-ui Select forbids '' as an item value — sentinel for "unset/clear". */
const NONE = '__none__'

const formFields = {
  gender: GENDER_VALUES,
  group_age: GROUP_AGE_VALUES,
  contact_type: CONTACT_TYPE_VALUES,
  status: USER_STATUS_VALUES,
} as const

type EnumField = keyof typeof formFields

export interface UserFormProps {
  mode: 'create' | 'edit'
  /** Required in edit mode (updateUserSchema.id). */
  userId?: string
  options: UserFormOptions
  /** Edit pre-fill (dtoToFormValues output); create starts empty. */
  initialValues?: UserFormInitialValues
  /** Edit only: users.image as stored (OAuth URL or /uploads/avatars/… path); null = none. */
  image?: string | null
}

interface UserFormValues {
  full_name: string
  email: string
  role_id: string
  status: string
  country_id: string
  followed_by_id: string
  contacted_by_id: string
  local_hour: string
  media_contacted: string
  first_activity_date: string
  gender: string
  group_age: string
  occupation: string
  contact_type: string
  social: SocialFormEntry[]
}

const EMPTY_VALUES: UserFormValues = {
  full_name: '',
  email: '',
  role_id: '',
  status: '',
  country_id: '',
  followed_by_id: '',
  contacted_by_id: '',
  local_hour: '',
  media_contacted: '',
  first_activity_date: '',
  gender: '',
  group_age: '',
  occupation: '',
  contact_type: '',
  social: [],
}

function defaultsFrom(
  mode: UserFormProps['mode'],
  initialValues?: UserFormInitialValues
): UserFormValues {
  if (mode === 'edit' && initialValues) {
    // Edit pre-fills real values; selects never show the sentinel in initial data.
    return { ...EMPTY_VALUES, ...initialValues }
  }
  return { ...EMPTY_VALUES }
}

export function UserForm({ mode, userId, options, initialValues, image }: UserFormProps) {
  const t = useTranslations('users')
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [])

  // Edit resolver WITHOUT `id`: the form values never contain it (it is spliced
  // into the submit payload below), so validating the full updateUserSchema here
  // would produce a silent resolver error on a field with no UI — blocking every
  // edit submit. The server action still validates updateUserSchema (id required).
  const schema = mode === 'edit' ? updateUserSchema.omit({ id: true }) : createUserSchema
  const form = useForm<UserFormValues>({
    resolver: zodResolver(schema) as unknown as Resolver<UserFormValues>,
    defaultValues: defaultsFrom(mode, initialValues),
    mode: 'onSubmit',
  })

  const onSubmit = form.handleSubmit(async (values) => {
    // zodResolver output = NORMALIZED payload (''→null, CSV→array, date→ISO).
    const raw = mode === 'edit' ? { ...values, id: userId } : values
    const result = mode === 'edit' ? await updateUserAction(raw) : await createUserAction(raw)

    if (result.success) {
      toast({
        title: t(mode === 'edit' ? 'form.success.edit' : 'form.success.create'),
        description: result.data.full_name,
      })
      router.push(`/users/${result.data.id}`)
      return
    }

    const errorKey = `form.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('form.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof UserFormValues, {
        message: result.error.message,
      })
    }
  })

  const renderText = (
    name: keyof UserFormValues,
    opts?: { type?: string; autoComplete?: string }
  ) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={name}>{t(`form.fields.${name}`)}</Label>
      <Input
        id={name}
        type={opts?.type ?? 'text'}
        autoComplete={opts?.autoComplete}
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

  /**
   * Controlled base-ui Select via Controller (RegistrationForm pattern).
   * allowNone=false keeps required-ish selects (role/status) without a clear option;
   * the ''→null path then only exists for tampered payloads (rejected by the schema).
   */
  const renderSelect = (
    name: keyof UserFormValues,
    items: Array<{ value: string; label: string }>,
    opts?: { allowNone?: boolean }
  ) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={name}>{t(`form.fields.${name}`)}</Label>
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => {
          const selectItems = opts?.allowNone
            ? [{ value: NONE, label: t('form.none') }, ...items]
            : items
          return (
            <Select
              value={(field.value as string) || null}
              items={selectItems}
              onValueChange={(value) => {
                const next = value === null || value === NONE ? '' : String(value)
                field.onChange(next)
              }}
            >
              <SelectTrigger id={name} className="w-full">
                <SelectValue placeholder={t('form.placeholder')} />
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

  const renderEnum = (name: EnumField, opts?: { allowNone?: boolean }) =>
    renderSelect(
      name,
      formFields[name].map((value) => ({ value, label: t(`form.options.${name}.${value}`) })),
      opts
    )

  return (
    <div className="flex flex-col gap-6">
      {/* Photo — edit mode only (the row must exist before a photo can be attached).
          Outside the <form>: upload/remove are their own server actions (users.write),
          never part of the JSON submit payload. */}
      {mode === 'edit' && userId ? (
        <AvatarEditor
          image={image ?? null}
          namespace="users"
          errorsPath="form.errors"
          idPrefix="user_avatar"
          onUpload={(formData) => updateUserAvatarAction(userId, formData)}
          onRemove={() => removeUserAvatarAction(userId)}
        />
      ) : null}
      <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
        {/* Identity — the four contract-required-ish columns (full_name/email/role_id + status) */}
        <div className="grid gap-5 sm:grid-cols-2">
          {renderText('full_name', { autoComplete: 'name' })}
          {renderText('email', { type: 'email', autoComplete: 'email' })}
          {renderSelect(
            'role_id',
            options.roles.map((r) => ({ value: r.id, label: r.name }))
          )}
          {renderEnum('status', { allowNone: mode === 'create' })}
        </div>

        {/* Relationships — all clearable via the sentinel (→ NULL) */}
        <div className="grid gap-5 sm:grid-cols-2">
          {renderSelect(
            'country_id',
            options.countries.map((c) => ({ value: c.id, label: c.name })),
            { allowNone: true }
          )}
          {renderSelect(
            'followed_by_id',
            options.collaborators.map((u) => ({ value: u.id, label: u.full_name })),
            { allowNone: true }
          )}
          {renderSelect(
            'contacted_by_id',
            options.collaborators.map((u) => ({ value: u.id, label: u.full_name })),
            { allowNone: true }
          )}
          {renderText('local_hour')}
        </div>

        {/* Demographics + tracking (shared field semantics with the registration form) */}
        <div className="grid gap-5 sm:grid-cols-2">
          {renderEnum('gender', { allowNone: true })}
          {renderEnum('group_age', { allowNone: true })}
          {renderEnum('contact_type', { allowNone: true })}
          {renderText('occupation', { autoComplete: 'organization-title' })}
          {renderText('first_activity_date', { type: 'date' })}
          <div className="flex flex-col gap-2">
            <Label htmlFor="media_contacted">{t('form.fields.media_contacted')}</Label>
            <Input
              id="media_contacted"
              placeholder={t('form.placeholder_media')}
              aria-invalid={Boolean(form.formState.errors.media_contacted)}
              {...form.register('media_contacted')}
            />
            <p className="text-xs text-muted-foreground">{t('form.media_hint')}</p>
            {form.formState.errors.media_contacted ? (
              <p role="alert" className="text-sm text-destructive">
                {form.formState.errors.media_contacted.message}
              </p>
            ) : null}
          </div>
        </div>

        {/* Social networks — multi-select + per-network handle inputs. Stored
            entries pre-fill even if the network was deactivated since (data is
            kept); blank handles are silently dropped by the shared schema. */}
        <Controller
          control={form.control}
          name="social"
          render={({ field }) => (
            <SocialNetworksField
              networks={options.socialNetworks}
              value={field.value ?? []}
              onChange={field.onChange}
              invalid={Boolean(form.formState.errors.social)}
              idPrefix="user_social"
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
            {form.formState.isSubmitting
              ? t('form.submitting')
              : t(mode === 'edit' ? 'form.submit_edit' : 'form.submit_create')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={form.formState.isSubmitting}
            onClick={() => router.push(mode === 'edit' && userId ? `/users/${userId}` : '/users')}
          >
            {t('form.cancel')}
          </Button>
        </div>
      </form>
    </div>
  )
}
