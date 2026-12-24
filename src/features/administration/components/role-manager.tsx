'use client'

/**
 * Save model: a local draft of permission-id sets per role; Save commits ONLY the
 * dirty roles, one setRolePermissionsAction call each — the repository diffs inside
 * ONE audited transaction per role (role_permissions triggers fire per changed link,
 * so the audit trail shows exactly the deltas). Per-row calls (instead of one giant
 * multi-role transaction) keep failures isolated and the diff audit-per-role honest.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { toast } from '@/components/ui/use-toast'
import { Check, X } from 'lucide-react'
import type { RolesMatrix } from '@/types/settings'
import { rolesMatrixAction, setRolePermissionsAction } from '../actions/settings.actions'

const ROLES_QUERY_KEY = ['roles-matrix'] as const

type Draft = Record<string, string[]>

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((id) => set.has(id))
}

export function RoleManager({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('administration')
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: ROLES_QUERY_KEY,
    queryFn: async () => {
      const result = await rolesMatrixAction()
      if (!result.success) throw new Error(result.error.message)
      return result.data
    },
  })

  const matrix = query.data as RolesMatrix | undefined
  // Local edits are per-role OVERRIDES on top of fresh server data (no setState-in-
  // effect re-seeding — React Compiler rule; the matrix itself stays the baseline, so
  // post-save refetches automatically re-sync untouched roles).
  const [overrides, setOverrides] = useState<Draft>({})

  const draftOf = (roleId: string): string[] => {
    const base = matrix?.roles.find((role) => role.id === roleId)?.permissions ?? []
    return overrides[roleId] ?? base
  }

  const dirtyRoleIds = useMemo(() => {
    if (!matrix) return []
    return matrix.roles
      .filter((role) => !sameSet(draftOf(role.id), role.permissions))
      .map((role) => role.id)
    // draftOf closes over overrides/matrix — both are the real deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matrix, overrides])

  const toggle = (roleId: string, permissionId: string) => {
    setOverrides((prev) => {
      const current = prev[roleId] ?? matrix?.roles.find((r) => r.id === roleId)?.permissions ?? []
      const next = current.includes(permissionId)
        ? current.filter((id) => id !== permissionId)
        : [...current, permissionId]
      return { ...prev, [roleId]: next }
    })
  }

  /** Drop local overrides for roles the server just accepted (fresh matrix wins). */
  const clearOverrides = (roleIds: string[]) =>
    setOverrides((prev) => {
      const next = { ...prev }
      for (const id of roleIds) delete next[id]
      return next
    })

  const save = async () => {
    if (!matrix) return
    const targets = [...dirtyRoleIds]
    const applied: string[] = []
    for (const roleId of targets) {
      const result = await setRolePermissionsAction({
        role_id: roleId,
        permission_ids: draftOf(roleId),
      })
      if (!result.success) {
        const errorKey = `roles.errors.${result.error.code}`
        toast({
          variant: 'destructive',
          title: t.has(errorKey) ? t(errorKey) : t('roles.errors.generic'),
          description: result.error.message,
        })
        // Server is the truth for every role — refetch; only UNapplied overrides stay.
        clearOverrides(applied)
        void queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY })
        return
      }
      applied.push(roleId)
    }
    toast({ title: t('roles.save.success'), description: String(applied.length) })
    clearOverrides(applied)
    void queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY })
  }

  const reset = () => setOverrides({})

  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.setAttribute('data-ready', 'true')
  }, [])

  if (query.isLoading || !matrix) {
    return (
      <div ref={rootRef} className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t('roles.loading')}</p>
      </div>
    )
  }

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {canEdit ? t('roles.hint_edit') : t('roles.hint_readonly')}
        </p>
        {canEdit && dirtyRoleIds.length > 0 ? (
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={reset}>
              <X aria-hidden="true" />
              {t('roles.discard')}
            </Button>
            <Button onClick={() => void save()}>
              <Check aria-hidden="true" />
              {t('roles.save.label')}{' '}
              <span className="ml-1 tabular-nums">({dirtyRoleIds.length})</span>
            </Button>
          </div>
        ) : null}
      </div>

      {matrix.roles.map((role) => {
        const selected = new Set(draftOf(role.id))
        return (
          <Card key={role.id}>
            <CardContent className="flex flex-col gap-3 pt-6">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold">{role.name}</h3>
                {role.is_system ? (
                  <Badge variant="secondary">{t('roles.system_badge')}</Badge>
                ) : null}
                <span className="text-sm text-muted-foreground">
                  {selected.size}/{matrix.permissions.length}
                </span>
              </div>
              {role.description ? (
                <p className="text-sm text-muted-foreground">{role.description}</p>
              ) : null}

              <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                {matrix.permissions.map((permission) => {
                  const checked = selected.has(permission.id)
                  return (
                    <label
                      key={permission.id}
                      className={
                        canEdit
                          ? 'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted'
                          : 'flex items-center gap-2 rounded-md px-2 py-1 text-sm'
                      }
                    >
                      {canEdit ? (
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          checked={checked}
                          onChange={() => toggle(role.id, permission.id)}
                          aria-label={`${role.name}: ${permission.key}`}
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="inline-flex size-4 items-center justify-center"
                        >
                          {checked ? (
                            <Check className="size-4 text-primary" />
                          ) : (
                            <X className="size-4 text-muted-foreground/40" />
                          )}
                        </span>
                      )}
                      <code className="font-mono text-xs">{permission.key}</code>
                    </label>
                  )
                })}
              </div>
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
