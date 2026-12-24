'use client'

import { useEffect, useRef } from 'react'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import Turnstile from 'react-turnstile'
import { useTranslations } from 'next-intl'
import { useRouter } from '@/i18n/navigation'
import { toast } from '@/components/ui/use-toast'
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
import { SocialNetworksField } from '@/components/shared/SocialNetworksField'
import { submitRegistrationAction } from '../actions/submit-registration.action'
import { ContactedByCombobox } from './ContactedByCombobox'
import {
  registrationFormClientSchema,
  CONTACT_TYPE_VALUES,
  GENDER_VALUES,
  GROUP_AGE_VALUES,
  type RegistrationFormValues,
  type SubmitRegistrationInput,
} from '../schemas/registration.schema'

/** Placeholder values shipped in .env.example — treated as "not configured". */
const PLACEHOLDER_PREFIX = 'replace-with'

const selectOptions = {
  gender: GENDER_VALUES,
  group_age: GROUP_AGE_VALUES,
  contact_type: CONTACT_TYPE_VALUES,
} as const

type SelectField = keyof typeof selectOptions

export interface RegistrationFormProps {
  /** ACTIVE social network names from the catalog; empty → the field is hidden. */
  socialNetworks: string[]
}

export function RegistrationForm({ socialNetworks }: RegistrationFormProps) {
  const t = useTranslations('registration')
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.setAttribute('data-ready', 'true')
  }, [])

  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
  const turnstileEnabled = Boolean(siteKey && !siteKey.startsWith(PLACEHOLDER_PREFIX))

  const form = useForm<RegistrationFormValues>({
    // Client mirror schema: identical rules/normalizations; turnstileToken/website are
    // optional only because the widget fills the token AFTER mount — the server enforces
    // both (never trust the client).
    resolver: zodResolver(
      registrationFormClientSchema
    ) as unknown as Resolver<RegistrationFormValues>,
    defaultValues: {
      full_name: '',
      email: '',
      contact_type: '',
      gender: '',
      group_age: '',
      occupation: '',
      local_hour: '',
      media_contacted: '',
      contacted_by_id: '',
      social: [],
      website: '',
      turnstileToken: '',
    },
    mode: 'onSubmit',
  })

  // NOTE: zodResolver applies the schema's transforms, so `values` here is the NORMALIZED
  // output (CSV media → string[], enums canonical, '' → absent) — not the raw fields.
  // The server re-validates regardless (rule: client is never trusted).
  const onSubmit = form.handleSubmit(async (values) => {
    const normalized = values as unknown as SubmitRegistrationInput & { website?: string }

    const result = await submitRegistrationAction({
      ...normalized,
      turnstileToken: normalized.turnstileToken || 'dev-no-turnstile',
    })

    if (result.success) {
      toast({
        title: t('form.success.title'),
        description: t('form.success.description'),
      })
      router.push('/registration/success')
      return
    }

    const errorKey = `form.errors.${result.error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t('form.errors.generic'),
      description: result.error.message,
    })
    if (result.error.field) {
      form.setError(result.error.field as keyof RegistrationFormValues, {
        message: result.error.message,
      })
    }
    // Reset the challenge after a failed verify (tokens are single-use).
    if (turnstileEnabled && result.error.code === 'BOT_DETECTED') {
      form.setValue('turnstileToken', '')
    }
  })

  const renderSelect = (name: SelectField) => {
    const items = selectOptions[name].map((value) => ({
      value,
      label: t(`options.${name}.${value}`),
    }))
    // Controller (not watch()): RHF subscription without the memoization warning; the
    // enum '' (placeholder) maps to null-ish on the schema side.
    return (
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => (
          <Select
            value={(field.value as string) || null}
            items={items}
            onValueChange={(value) => field.onChange((value ?? '') as string)}
          >
            <SelectTrigger id={name} className="w-full">
              <SelectValue placeholder={t('fields.placeholder_optional')} />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      />
    )
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor="full_name">{t('fields.full_name')}</Label>
        <Input
          id="full_name"
          autoComplete="name"
          aria-invalid={Boolean(form.formState.errors.full_name)}
          {...form.register('full_name')}
        />
        {form.formState.errors.full_name ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.full_name.message}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="email">{t('fields.email')}</Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          aria-invalid={Boolean(form.formState.errors.email)}
          {...form.register('email')}
        />
        {form.formState.errors.email ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.email.message}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="contact_type">{t('fields.contact_type')}</Label>
        {renderSelect('contact_type')}
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="gender">{t('fields.gender')}</Label>
          {renderSelect('gender')}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="group_age">{t('fields.group_age')}</Label>
          {renderSelect('group_age')}
        </div>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="occupation">{t('fields.occupation')}</Label>
          <Input
            id="occupation"
            autoComplete="organization-title"
            {...form.register('occupation')}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="local_hour">{t('fields.local_hour')}</Label>
          <Input
            id="local_hour"
            placeholder={t('fields.placeholder_local_hour')}
            {...form.register('local_hour')}
          />
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="media_contacted">{t('fields.media_contacted')}</Label>
        <Input
          id="media_contacted"
          placeholder={t('fields.placeholder_media')}
          {...form.register('media_contacted')}
        />
        <p className="text-xs text-muted-foreground">{t('fields.media_hint')}</p>
      </div>

      {/* Optional, searchable "contacted by" picker (names of active collaborators).
          Controller: the combobox owns an object value; RHF stores the UUID only. */}
      <div className="flex flex-col gap-2">
        <Label htmlFor="contacted_by_id">{t('fields.contacted_by')}</Label>
        <Controller
          control={form.control}
          name="contacted_by_id"
          render={({ field }) => (
            <ContactedByCombobox
              value={field.value ?? ''}
              onChange={field.onChange}
              invalid={Boolean(form.formState.errors.contacted_by_id)}
            />
          )}
        />
        <p className="text-xs text-muted-foreground">{t('contacted_by.hint')}</p>
        {form.formState.errors.contacted_by_id ? (
          <p role="alert" className="text-sm text-destructive">
            {form.formState.errors.contacted_by_id.message}
          </p>
        ) : null}
      </div>

      {/* Social networks: multi-select + one handle input per selection. Entries
          with blank handles are silently dropped by the shared social schema;
          the server re-checks every platform against the ACTIVE catalog. */}
      <Controller
        control={form.control}
        name="social"
        render={({ field }) => (
          <SocialNetworksField
            networks={socialNetworks}
            value={field.value ?? []}
            onChange={field.onChange}
            invalid={Boolean(form.formState.errors.social)}
            idPrefix="registration_social"
          />
        )}
      />
      {form.formState.errors.social ? (
        <p role="alert" className="text-sm text-destructive">
          {form.formState.errors.social.message}
        </p>
      ) : null}

      {/* Honeypot: hidden from humans, bots fill it; the SERVER rejects filled
          honeypots as BOT_DETECTED before any DB work. */}
      <div aria-hidden="true" className="absolute -left-[9999px] size-px overflow-hidden">
        <Label htmlFor="website">Website</Label>
        <Input id="website" tabIndex={-1} autoComplete="off" {...form.register('website')} />
      </div>

      {turnstileEnabled ? (
        <Turnstile
          sitekey={siteKey as string}
          onVerify={(token) => form.setValue('turnstileToken', token)}
          onExpire={() => form.setValue('turnstileToken', '')}
        />
      ) : null}
      {!turnstileEnabled && process.env.NODE_ENV !== 'production' ? (
        <p className="text-xs text-muted-foreground">{t('form.turnstile_dev_note')}</p>
      ) : null}

      <Button type="submit" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting ? t('form.submitting') : t('form.submit')}
      </Button>
    </form>
  )
}
