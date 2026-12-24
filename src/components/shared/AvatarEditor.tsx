'use client'

/**
 * Shared avatar/photo editor — extracted from ProfileForm so the users edit form
 * reuses the exact same UX and client-side pre-checks.
 *
 * Behaviour contract (unchanged from the original profile implementation):
 *  - picking a file only creates a local blob preview; nothing uploads until the
 *    explicit Upload click (server ALWAYS re-validates size on the actual bytes
 *    and type on magic signatures);
 *  - blob previews are revoked on replace/unmount (no URL leak);
 *  - removal goes through ConfirmDialog and the caller-provided action.
 *
 * The caller owns the server contract: `onUpload`/`onRemove` wrap the feature's
 * server actions (profile.self for own photo, users.write for managed users).
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { useRouter } from '@/i18n/navigation'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { toast } from '@/components/ui/use-toast'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { ImagePlus, Loader2, Trash2 } from 'lucide-react'
import type { ActionResult } from '@/types/api'
import {
  AVATAR_ACCEPT,
  AVATAR_MAX_BYTES,
  avatarDisplaySrc,
} from '@/features/profile/lib/avatar-policy'

export interface AvatarEditorProps {
  /** users.image as stored (absolute OAuth URL or /uploads/avatars/… path); null = none. */
  image: string | null
  /** Multipart form data with an `avatar` File part → validated + stored server-side. */
  onUpload: (formData: FormData) => Promise<ActionResult<{ image: string | null }>>
  onRemove: () => Promise<ActionResult<{ image: string | null }>>
  /** i18n namespace holding the avatar.* keys (defaults to the profile wording). */
  namespace?: string
  /** Sub-path of the namespace's error map ('errors' for profile, 'form.errors' for users). */
  errorsPath?: string
  /** Base id for the file input/label/heading — unique per page instance. */
  idPrefix?: string
}

export function AvatarEditor({
  image,
  onUpload,
  onRemove,
  namespace = 'profile',
  errorsPath = 'errors',
  idPrefix = 'avatar',
}: AvatarEditorProps) {
  const t = useTranslations(namespace)
  const tu = useTranslations('users')
  const router = useRouter()
  // idPrefix keeps ids unique per instance (profile page uses the historical
  // "avatar" prefix — e2e tests target #avatar_file; users edit passes its own).
  const inputId = `${idPrefix}_file`
  const headingId = `${idPrefix}-heading`
  const hintId = `${idPrefix}-hint`

  const [savedImage, setSavedImage] = useState(image)
  // Locally picked file awaiting an explicit Upload click (blob preview + handle).
  const [pending, setPending] = useState<{ file: File; previewUrl: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Release blob previews on replace/unmount (no URL leak).
  useEffect(() => {
    return () => {
      if (pending) URL.revokeObjectURL(pending.previewUrl)
    }
  }, [pending])

  const onSelectFile = (file: File | null) => {
    if (!file) {
      setPending(null)
      return
    }
    // Client-side UX pre-checks mirror the server rules (the server ALWAYS re-validates
    // size on the actual bytes and type on magic signatures).
    if (file.size > AVATAR_MAX_BYTES) {
      toast({
        variant: 'destructive',
        title: tu('form.errors.VALIDATION_ERROR'),
        description: t('avatar.error_too_large', {
          max: Math.floor(AVATAR_MAX_BYTES / (1024 * 1024)),
        }),
      })
      return
    }
    const declaredOk = AVATAR_ACCEPT.split(',').includes(file.type)
    if (!declaredOk) {
      toast({
        variant: 'destructive',
        title: tu('form.errors.VALIDATION_ERROR'),
        description: t('avatar.error_type'),
      })
      return
    }
    setPending((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl)
      return { file, previewUrl: URL.createObjectURL(file) }
    })
  }

  const reportError = (error: { code: string; message: string }) => {
    const errorKey = `${errorsPath}.${error.code}`
    toast({
      variant: 'destructive',
      title: t.has(errorKey) ? t(errorKey) : t(`${errorsPath}.generic`),
      description: error.message,
    })
  }

  const uploadAvatar = async () => {
    if (!pending) return
    setUploading(true)
    try {
      const data = new FormData()
      data.set('avatar', pending.file)
      const result = await onUpload(data)
      if (result.success) {
        setSavedImage(result.data.image)
        setPending(null)
        toast({ title: t('avatar.success_upload') })
        router.refresh()
      } else {
        reportError(result.error)
      }
    } finally {
      setUploading(false)
    }
  }

  const confirmRemoveAvatar = async () => {
    setRemoving(true)
    try {
      const result = await onRemove()
      if (result.success) {
        setSavedImage(null)
        setPending(null)
        toast({ title: t('avatar.success_remove') })
        router.refresh()
      } else {
        reportError(result.error)
      }
    } finally {
      setRemoving(false)
    }
  }

  // Stored uploads are served by the runtime /api/avatars route (public/ is a boot
  // snapshot under `next start`); blob previews and OAuth URLs pass through unchanged.
  const previewSrc = pending?.previewUrl ?? avatarDisplaySrc(savedImage)

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-medium">
        {t('avatar.title')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('avatar.description')}</p>
      <div className="flex flex-wrap items-center gap-4">
        <span
          className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted"
          aria-hidden={!previewSrc}
        >
          {previewSrc ? (
            // eslint-disable-next-line @next/next/no-img-element -- preview is either a local blob: URL (pre-upload) or a stored 80px avatar; next/image cannot optimize blob URLs and adds nothing at this size
            <img
              src={previewSrc}
              alt={t('avatar.preview_alt')}
              referrerPolicy="no-referrer"
              className="size-full object-cover"
            />
          ) : (
            <ImagePlus aria-hidden="true" className="size-6 text-muted-foreground" />
          )}
        </span>
        <div className="flex flex-col gap-1">
          {/* Visually-hidden native input WITH its own sr-only label — the button
              forwards to it; a visually-hidden input still needs a programmatic name
              for keyboard + screen-reader users. */}
          <Label htmlFor={inputId} className="sr-only">
            {t('avatar.file_label')}
          </Label>
          <input
            ref={fileInputRef}
            id={inputId}
            type="file"
            accept={AVATAR_ACCEPT}
            aria-describedby={hintId}
            className="sr-only"
            onChange={(event) => onSelectFile(event.target.files?.[0] ?? null)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading || removing}
            >
              {t('avatar.choose')}
            </Button>
            {pending ? (
              <Button type="button" onClick={() => void uploadAvatar()} disabled={uploading}>
                {uploading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                {t('avatar.upload')}
              </Button>
            ) : savedImage ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmRemove(true)}
                disabled={uploading || removing}
              >
                <Trash2 aria-hidden="true" />
                {t('avatar.remove')}
              </Button>
            ) : null}
          </div>
          <p id={hintId} className="text-xs text-muted-foreground">
            {t('avatar.hint', { max: Math.floor(AVATAR_MAX_BYTES / (1024 * 1024)) })}
          </p>
          {pending ? (
            <p role="status" className="text-xs">
              {t('avatar.pending', { name: pending.file.name })}
            </p>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        entityName={t('avatar.entity_name')}
        onConfirm={confirmRemoveAvatar}
      />
    </section>
  )
}
