'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Search, X } from 'lucide-react'

export const FILTER_NONE = '__all__'

export interface FilterSelectConfig {
  id: string
  label: string
  options: Array<{ value: string; label: string }>
  value: string
}

export interface FilterBarProps {
  searchPlaceholder?: string
  searchValue: string
  onSearchChange: (value: string) => void
  selects?: FilterSelectConfig[]
  onSelectChange: (id: string, value: string) => void
  onApply: () => void
  onClear: () => void
  hasActiveFilters?: boolean
}

export function FilterBar({
  searchPlaceholder,
  searchValue,
  onSearchChange,
  selects = [],
  onSelectChange,
  onApply,
  onClear,
  hasActiveFilters = false,
}: FilterBarProps) {
  const t = useTranslations('table')
  const formRef = React.useRef<HTMLFormElement>(null)

  return (
    <form
      ref={formRef}
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        onApply()
      }}
    >
      <div className="relative min-w-52 flex-1 sm:max-w-xs">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          value={searchValue}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={searchPlaceholder ?? t('search_placeholder')}
          aria-label={t('search_placeholder')}
          className="pl-8"
        />
      </div>

      {selects.map((select) => (
        <Select
          key={select.id}
          value={select.value}
          onValueChange={(value) => onSelectChange(select.id, String(value ?? FILTER_NONE))}
          items={[{ value: FILTER_NONE, label: t('all') }, ...select.options]}
        >
          <SelectTrigger aria-label={select.label} className="w-fit min-w-36">
            <SelectValue placeholder={select.label} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={FILTER_NONE}>{t('all')}</SelectItem>
            {select.options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ))}

      <div className="flex items-center gap-2">
        <Button type="submit">{t('apply_filters')}</Button>
        {hasActiveFilters && (
          <Button type="button" variant="ghost" onClick={onClear}>
            <X aria-hidden="true" />
            {t('clear_filters')}
          </Button>
        )}
      </div>
    </form>
  )
}
