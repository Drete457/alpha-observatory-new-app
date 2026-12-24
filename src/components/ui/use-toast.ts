'use client'

// Durations are explicit: sonner auto-dismisses EVERY toast type after its 4000ms default
// (errors are NOT sticky by default). Success = 3s; error = manual dismiss only.
import { toast as sonnerToast } from 'sonner'

export function toast(options: {
  title: string
  description?: string
  variant?: 'default' | 'destructive'
}) {
  if (options.variant === 'destructive') {
    sonnerToast.error(options.title, {
      description: options.description,
      duration: Infinity, // manual dismiss only
    })
  } else {
    sonnerToast.success(options.title, {
      description: options.description,
      duration: 3000, // auto-dismiss after 3 seconds
    })
  }
}
