import { and, eq, sql } from 'drizzle-orm'
import { AlreadyExistsError } from '@/lib/errors'
import {
  settingsCountries,
  settingsGeneric,
  settingsSocialNetworks,
  userSocial,
  users,
} from '@/server/db/schema'
import { generateId } from '@/lib/utils'
import { NotFoundError } from '@/lib/errors'
import type { AuditContext } from '@/server/services/audit.service'
import type {
  Country,
  CountryWithUsage,
  GenericSetting,
  GenericSettingType,
  SocialNetwork,
  SocialNetworkWithUsage,
} from '@/types/settings'
import { BaseRepository, type DatabaseTransaction } from './base.repository'

type GenericRow = typeof settingsGeneric.$inferSelect
type CountryRow = typeof settingsCountries.$inferSelect

function toSetting(row: GenericRow): GenericSetting {
  return { ...row }
}

function toCountry(row: CountryRow): Country {
  return { ...row }
}

export interface UpsertGenericData {
  id: string
  value: unknown
  type: GenericSettingType
  /** undefined = leave the existing description untouched; null = clear it. */
  description?: string | null
}

export interface CreateCountryData {
  name: string
  code: string
  timezone: string
  is_active?: boolean
}

export type CountryUpdatePatch = {
  name?: string
  code?: string
  timezone?: string
  is_active?: boolean
}

class SettingsRepository extends BaseRepository {
  // -------------------------------------------------------------------------
  // settings_generic
  // -------------------------------------------------------------------------

  /** Full store (small by design — key-value settings, not a paged dataset). */
  async listAll(tx?: DatabaseTransaction): Promise<GenericSetting[]> {
    const rows = await this.client(tx).select().from(settingsGeneric).orderBy(settingsGeneric.id)
    return rows.map(toSetting)
  }

  async findById(id: string, tx?: DatabaseTransaction): Promise<GenericSetting | null> {
    const rows = await this.client(tx)
      .select()
      .from(settingsGeneric)
      .where(eq(settingsGeneric.id, id))
      .limit(1)
    return rows[0] ? toSetting(rows[0]) : null
  }

  /**
   * Audited upsert (natural-key create/edit). Returns the row AFTER the write so the
   * caller sees the persisted type/value/description.
   */
  async upsert(data: UpsertGenericData, ctx: AuditContext): Promise<GenericSetting> {
    const run = async (tx: DatabaseTransaction): Promise<GenericSetting> => {
      const update: Record<string, unknown> = {
        value: data.value,
        type: data.type,
        updated_by_id: ctx.userId,
      }
      if (data.description !== undefined) update.description = data.description
      await tx
        .insert(settingsGeneric)
        .values({
          id: data.id,
          value: data.value,
          type: data.type,
          description: data.description ?? null,
          updated_by_id: ctx.userId,
        })
        .onDuplicateKeyUpdate({ set: update })
      const rows = await tx
        .select()
        .from(settingsGeneric)
        .where(eq(settingsGeneric.id, data.id))
        .limit(1)
      if (!rows[0]) {
        throw new NotFoundError(`settings_generic upsert succeeded but key ${data.id} not found`)
      }
      return toSetting(rows[0])
    }
    return this.withAudit(ctx, run)
  }

  /** Audited hard delete (no deleted_at on settings). 0 rows → NotFoundError. */
  async remove(id: string, ctx: AuditContext): Promise<void> {
    await this.withAudit(ctx, async (tx) => {
      const result = await tx.delete(settingsGeneric).where(eq(settingsGeneric.id, id))
      if (affectedRows(result) === 0) {
        throw new NotFoundError(`Setting ${id} not found`)
      }
    })
  }

  // -------------------------------------------------------------------------
  // settings_countries
  // -------------------------------------------------------------------------

  async listWithUsage(tx?: DatabaseTransaction): Promise<CountryWithUsage[]> {
    const rows = await this.client(tx)
      .select({
        id: settingsCountries.id,
        name: settingsCountries.name,
        code: settingsCountries.code,
        timezone: settingsCountries.timezone,
        is_active: settingsCountries.is_active,
        users_count: sql<number>`COUNT(${users.id})`,
      })
      .from(settingsCountries)
      .leftJoin(users, eq(users.country_id, settingsCountries.id))
      .groupBy(settingsCountries.id)
      .orderBy(settingsCountries.name)
    return rows.map((r) => ({ ...r, users_count: Number(r.users_count) }))
  }

  async findCountryById(id: string, tx?: DatabaseTransaction): Promise<Country | null> {
    const rows = await this.client(tx)
      .select()
      .from(settingsCountries)
      .where(eq(settingsCountries.id, id))
      .limit(1)
    return rows[0] ? toCountry(rows[0]) : null
  }

  /** uniq_settings_countries_code pre-check (case-insensitive via utf8mb4 collation). */
  async findCountryByCode(code: string, tx?: DatabaseTransaction): Promise<Country | null> {
    const rows = await this.client(tx)
      .select()
      .from(settingsCountries)
      .where(eq(settingsCountries.code, code))
      .limit(1)
    return rows[0] ? toCountry(rows[0]) : null
  }

  async createCountry(data: CreateCountryData, ctx: AuditContext): Promise<Country> {
    const id = generateId()
    const run = async (tx: DatabaseTransaction): Promise<Country> => {
      await tx.insert(settingsCountries).values({
        id,
        name: data.name,
        code: data.code,
        timezone: data.timezone,
        is_active: data.is_active ?? true,
      })
      const rows = await tx
        .select()
        .from(settingsCountries)
        .where(eq(settingsCountries.id, id))
        .limit(1)
      if (!rows[0]) {
        throw new NotFoundError(`settings_countries insert succeeded but row ${id} not found`)
      }
      return toCountry(rows[0])
    }
    return this.withAudit(ctx, run)
  }

  async updateCountry(
    id: string,
    patch: CountryUpdatePatch,
    ctx: AuditContext
  ): Promise<Country | null> {
    const run = async (tx: DatabaseTransaction): Promise<Country | null> => {
      const set: Record<string, unknown> = {}
      if (patch.name !== undefined) set.name = patch.name
      if (patch.code !== undefined) set.code = patch.code
      if (patch.timezone !== undefined) set.timezone = patch.timezone
      if (patch.is_active !== undefined) set.is_active = patch.is_active
      if (Object.keys(set).length > 0) {
        await tx.update(settingsCountries).set(set).where(eq(settingsCountries.id, id))
      }
      const rows = await tx
        .select()
        .from(settingsCountries)
        .where(eq(settingsCountries.id, id))
        .limit(1)
      return rows[0] ? toCountry(rows[0]) : null
    }
    return this.withAudit(ctx, run)
  }

  /**
   * Hard delete. FKs are SET NULL (users/pending_registrations), so linked rows lose
   * their country instead of blocking — the service passes usage via the DTO and the
   * UI confirms explicitly (D6). 0 rows → NotFoundError.
   */
  async deleteCountry(id: string, ctx: AuditContext): Promise<void> {
    await this.withAudit(ctx, async (tx) => {
      const result = await tx.delete(settingsCountries).where(eq(settingsCountries.id, id))
      if (affectedRows(result) === 0) {
        throw new NotFoundError(`Country not found`)
      }
    })
  }

  async listActive(tx?: DatabaseTransaction): Promise<Country[]> {
    const rows = await this.client(tx)
      .select()
      .from(settingsCountries)
      .where(and(eq(settingsCountries.is_active, true)))
      .orderBy(settingsCountries.name)
    return rows.map(toCountry)
  }

  // -------------------------------------------------------------------------
  // settings_social_networks (APPEND-ONLY catalog: create + toggle, NO delete,
  // NO rename — user_social.platform stores the name as a durable snapshot)
  // -------------------------------------------------------------------------

  async listSocialNetworksWithUsage(tx?: DatabaseTransaction): Promise<SocialNetworkWithUsage[]> {
    const rows = await this.client(tx)
      .select({
        id: settingsSocialNetworks.id,
        name: settingsSocialNetworks.name,
        is_active: settingsSocialNetworks.is_active,
        created_at: settingsSocialNetworks.created_at,
        users_count: sql<number>`COUNT(${userSocial.id})`,
      })
      .from(settingsSocialNetworks)
      .leftJoin(userSocial, eq(userSocial.platform, settingsSocialNetworks.name))
      .groupBy(settingsSocialNetworks.id)
      .orderBy(settingsSocialNetworks.name)
    return rows.map((r) => ({
      ...r,
      created_at: r.created_at.toISOString(),
      users_count: Number(r.users_count),
    }))
  }

  async findSocialNetworkById(id: string, tx?: DatabaseTransaction): Promise<SocialNetwork | null> {
    const rows = await this.client(tx)
      .select()
      .from(settingsSocialNetworks)
      .where(eq(settingsSocialNetworks.id, id))
      .limit(1)
    return rows[0] ?? null
  }

  /** Case-insensitive uniqueness pre-check (utf8mb4 collation + unique index backstop). */
  async findSocialNetworkByName(
    name: string,
    tx?: DatabaseTransaction
  ): Promise<SocialNetwork | null> {
    const rows = await this.client(tx)
      .select()
      .from(settingsSocialNetworks)
      .where(eq(settingsSocialNetworks.name, name))
      .limit(1)
    return rows[0] ?? null
  }

  async listActiveSocialNetworks(tx?: DatabaseTransaction): Promise<SocialNetwork[]> {
    const rows = await this.client(tx)
      .select()
      .from(settingsSocialNetworks)
      .where(eq(settingsSocialNetworks.is_active, true))
      .orderBy(settingsSocialNetworks.name)
    return rows
  }

  async createSocialNetwork(
    data: { name: string; is_active?: boolean },
    ctx: AuditContext
  ): Promise<SocialNetwork> {
    const id = generateId()
    const run = async (tx: DatabaseTransaction): Promise<SocialNetwork> => {
      try {
        await tx.insert(settingsSocialNetworks).values({
          id,
          name: data.name,
          is_active: data.is_active ?? true,
          created_by_id: ctx.userId,
        })
      } catch (error) {
        // Race backstop for the service pre-check (uniq name, case-insensitive collation).
        const candidate = error as { code?: string; cause?: { code?: string } }
        if ((candidate?.code ?? candidate?.cause?.code) === 'ER_DUP_ENTRY') {
          throw new AlreadyExistsError(`Social network ${data.name} already exists`)
        }
        throw error
      }
      const rows = await tx
        .select()
        .from(settingsSocialNetworks)
        .where(eq(settingsSocialNetworks.id, id))
        .limit(1)
      if (!rows[0]) {
        throw new NotFoundError(`settings_social_networks insert succeeded but row ${id} not found`)
      }
      return rows[0]
    }
    return this.withAudit(ctx, run)
  }

  /**
   * Activation toggle ONLY — deliberately NOT a generic patch: name is immutable
   * (historical user_social.platform snapshots must keep their meaning). Audited
   * by the settings_social_networks update trigger.
   */
  async setSocialNetworkActive(
    id: string,
    isActive: boolean,
    ctx: AuditContext
  ): Promise<SocialNetwork | null> {
    const run = async (tx: DatabaseTransaction): Promise<SocialNetwork | null> => {
      await tx
        .update(settingsSocialNetworks)
        .set({ is_active: isActive })
        .where(eq(settingsSocialNetworks.id, id))
      const rows = await tx
        .select()
        .from(settingsSocialNetworks)
        .where(eq(settingsSocialNetworks.id, id))
        .limit(1)
      return rows[0] ?? null
    }
    return this.withAudit(ctx, run)
  }
}

function affectedRows(result: unknown): number {
  const candidate = result as [{ affectedRows?: number }] | { affectedRows?: number }
  if (Array.isArray(candidate)) return Number(candidate[0]?.affectedRows ?? 0)
  return Number(candidate?.affectedRows ?? 0)
}

export const settingsRepository = new SettingsRepository()
