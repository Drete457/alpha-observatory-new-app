'use client'

import { useMemo } from 'react'
import { useTranslations } from 'next-intl'
import { XIcon } from 'lucide-react'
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
import type { SocialFormEntry } from '@/types/social'

export interface SocialNetworksFieldProps {
  /** ACTIVE catalog names — the options for NEW selections. */
  networks: string[]
  /** Selected entries; may contain since-deactivated platforms (edit pre-fill). */
  value: SocialFormEntry[]
  onChange: (next: SocialFormEntry[]) => void
  invalid?: boolean
  /** Unique id prefix (registration + users forms can coexist in tests). */
  idPrefix?: string
}

/**
 * Multi-select of social networks + one labeled handle input per selected network.
 *
 * Product rules baked in:
 *  - a selected network with a BLANK handle is silently not saved (the shared
 *    social schema drops it — the input stays visible with a hint, never an error);
 *  - selections can be removed (X button or deselect) and added at any time;
 *  - platforms already stored on the record stay listed even after an admin
 *    deactivates them (historical data is kept); once deselected they cannot be
 *    re-added — only ACTIVE catalog names are offered for new picks;
 *  - no active networks AND no stored entries → the whole field is hidden.
 */
export function SocialNetworksField({
  networks,
  value,
  onChange,
  invalid,
  idPrefix = 'social',
}: SocialNetworksFieldProps) {
  const t = useTranslations('social')

  const selectedPlatforms = useMemo(() => value.map((entry) => entry.platform), [value])

  // Options = active catalog + currently-selected legacy platforms (so a stored
  // entry can still be displayed and toggled off after deactivation).
  const items = useMemo(() => {
    const names = [...networks]
    for (const platform of selectedPlatforms) {
      if (!names.includes(platform)) names.push(platform)
    }
    return names.map((name) => ({ value: name, label: name }))
  }, [networks, selectedPlatforms])

  if (items.length === 0) return null

  const handleSelection = (next: string[]) => {
    const byPlatform = new Map(value.map((entry) => [entry.platform, entry]))
    // Keep existing order/handles; append newly selected platforms with blank handles.
    const merged: SocialFormEntry[] = next.map(
      (platform) => byPlatform.get(platform) ?? { platform, handle: '' }
    )
    onChange(merged)
  }

  const setHandle = (platform: string, handle: string) => {
    onChange(value.map((entry) => (entry.platform === platform ? { ...entry, handle } : entry)))
  }

  const remove = (platform: string) => {
    onChange(value.filter((entry) => entry.platform !== platform))
  }

  const selectId = `${idPrefix}_networks`

  return (
    <div className="flex flex-col gap-3">
      {/* Visible label targets ONLY the multi-select trigger — a fieldset legend
          would leak into every handle input's accessible name (label engine). */}
      <Label htmlFor={selectId}>{t('label')}</Label>
      <Select
        multiple
        items={items}
        value={selectedPlatforms}
        onValueChange={(next) => handleSelection(next as string[])}
      >
        <SelectTrigger id={selectId} className="w-full" aria-invalid={invalid || undefined}>
          <SelectValue placeholder={t('select_placeholder')}>
            {(selected: string[]) =>
              selected.length > 0 ? selected.join(', ') : t('select_placeholder')
            }
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{t('hint')}</p>

      {value.map((entry, index) => {
        const inputId = `${idPrefix}_handle_${index}`
        return (
          <div key={entry.platform} className="flex flex-col gap-2">
            <Label htmlFor={inputId}>{entry.platform}</Label>
            <div className="flex items-center gap-2">
              <Input
                id={inputId}
                value={entry.handle}
                onChange={(event) => setHandle(entry.platform, event.target.value)}
                placeholder={t('handle_placeholder')}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={255}
                className="flex-1"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('remove', { network: entry.platform })}
                onClick={() => remove(entry.platform)}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
