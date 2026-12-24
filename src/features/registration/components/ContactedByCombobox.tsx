'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { Combobox as ComboboxPrimitive } from '@base-ui/react/combobox'
import { CheckIcon, ChevronDownIcon, XIcon } from 'lucide-react'
import { cn } from 'cn'
import type { PaginatedResponse } from '@/types/api'

/** Names-only public shape served by GET /api/registration/collaborators. */
export interface CollaboratorOption {
  id: string
  full_name: string
}

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

async function fetchCollaborators(
  q: string,
  cursor: string | null
): Promise<PaginatedResponse<CollaboratorOption>> {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) })
  if (q) params.set('q', q)
  if (cursor) params.set('cursor', cursor)
  const res = await fetch(`/api/registration/collaborators?${params.toString()}`, {
    headers: { Accept: 'application/json' },
  })
  const body = (await res.json()) as
    | { success: true; data: PaginatedResponse<CollaboratorOption> }
    | { success: false; error: { code: string; message: string } }
  if (!res.ok || !body.success) {
    throw new Error(body.success ? 'Search failed' : body.error.code)
  }
  return body.data
}

export interface ContactedByComboboxProps {
  /** UUID of the selected collaborator; '' means none (optional field). */
  value: string
  onChange: (id: string) => void
  invalid?: boolean
}

/**
 * Searchable, infinitely-scrolling "contacted by" picker for the PUBLIC form.
 * Server-side filtering (filter={null}): typing debounces a names-only query;
 * an IntersectionObserver sentinel at the bottom of the popup fetches the next
 * cursor page as the user scrolls. The server re-validates the picked id on
 * submit — this component is UX, never an authorization boundary.
 */
export function ContactedByCombobox({ value, onChange, invalid }: ContactedByComboboxProps) {
  const t = useTranslations('registration.contacted_by')

  const [open, setOpen] = useState(false)
  const [inputValue, setInputValue] = useState('')
  const [query, setQuery] = useState('')
  // Label cache written ONLY by the selection handler: lets the picked name survive
  // page changes / new searches without an effect (derived state, not synced state).
  const [lastSelected, setLastSelected] = useState<CollaboratorOption | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)

  // Debounce typing so every keystroke is not a request (rate limit is 30/min).
  useEffect(() => {
    const timer = setTimeout(() => setQuery(inputValue.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [inputValue])

  const search = useInfiniteQuery({
    queryKey: ['registration-collaborators', query],
    queryFn: ({ pageParam }) => fetchCollaborators(query, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: open,
    staleTime: 30_000,
  })

  const items = useMemo(() => search.data?.pages.flatMap((page) => page.data) ?? [], [search.data])

  // Derived selection: the UUID prop is the source of truth ('' → none); the label
  // comes from the fetched pages or the last selection (no setState-in-effect).
  const selected = useMemo(() => {
    if (!value) return null
    return (
      items.find((item) => item.id === value) ?? (lastSelected?.id === value ? lastSelected : null)
    )
  }, [value, items, lastSelected])

  // Infinite scroll: observe the sentinel INSIDE the popup's scroll container.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = search
  useEffect(() => {
    if (!open || !sentinel || !hasNextPage || isFetchingNextPage) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage()
      },
      { root: popupRef.current, rootMargin: '120px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [open, sentinel, hasNextPage, isFetchingNextPage, fetchNextPage])

  return (
    <ComboboxPrimitive.Root<CollaboratorOption>
      items={items}
      // Server-side search: never let the primitive re-filter fetched pages.
      filter={null}
      value={selected}
      onValueChange={(item) => {
        setLastSelected(item)
        onChange(item?.id ?? '')
      }}
      inputValue={inputValue}
      onInputValueChange={(next) => setInputValue(next)}
      open={open}
      onOpenChange={setOpen}
      itemToStringLabel={(item) => item.full_name}
      isItemEqualToValue={(a, b) => a.id === b.id}
    >
      <div className="relative flex items-center">
        <ComboboxPrimitive.Input
          id="contacted_by_id"
          placeholder={t('search_placeholder')}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={invalid || undefined}
          className={cn(
            'h-9 w-full rounded-lg border border-input bg-transparent px-2.5 pr-14 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30',
            invalid && 'border-destructive ring-3 ring-destructive/20'
          )}
        />
        <div className="absolute right-1.5 flex items-center gap-0.5">
          <ComboboxPrimitive.Clear
            aria-label={t('clear')}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground data-hidden:hidden"
          >
            <XIcon className="size-3.5" />
          </ComboboxPrimitive.Clear>
          <ComboboxPrimitive.Trigger
            aria-label={t('open_list')}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <ChevronDownIcon className="size-4" />
          </ComboboxPrimitive.Trigger>
        </div>
      </div>

      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner sideOffset={4} className="isolate z-50 w-(--anchor-width)">
          <ComboboxPrimitive.Popup
            ref={popupRef}
            data-slot="combobox-content"
            className="max-h-64 w-(--anchor-width) overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 origin-(--transform-origin) duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          >
            <ComboboxPrimitive.List>
              {(item: CollaboratorOption) => (
                <ComboboxPrimitive.Item
                  key={item.id}
                  value={item}
                  className="relative flex w-full cursor-default items-center rounded-md py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <span className="flex-1 truncate">{item.full_name}</span>
                  <ComboboxPrimitive.ItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                    <CheckIcon className="size-4" />
                  </ComboboxPrimitive.ItemIndicator>
                </ComboboxPrimitive.Item>
              )}
            </ComboboxPrimitive.List>
            {/* Empty must stay mounted (screen-reader announcements); swap children. */}
            <ComboboxPrimitive.Empty className="px-2 py-3 text-sm text-muted-foreground">
              {search.isPending ? t('loading') : search.isError ? t('error') : t('no_results')}
            </ComboboxPrimitive.Empty>
            {isFetchingNextPage ? (
              <div role="status" className="px-2 py-2 text-xs text-muted-foreground">
                {t('loading')}
              </div>
            ) : null}
            {/* Sentinel: intersecting it (inside the popup scroller) loads the next page. */}
            <div ref={setSentinel} aria-hidden="true" className="h-px" />
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  )
}
