/**
 * 'use server' contract (Next 16): EVERY export must be an `export async function`.
 */
'use server'

import { ErrorCode, type ActionResult } from '@/types/api'
import type {
  CountryWithUsage,
  GenericSettingDTO,
  RolesMatrix,
  SocialNetworkWithUsage,
} from '@/types/settings'
import {
  createCountry,
  createSocialNetwork,
  deleteCountry,
  deleteGenericSetting,
  getRolesMatrix,
  listCountries,
  listGenericSettings,
  listSocialNetworks,
  setRolePermissions,
  setSocialNetworkActive,
  updateCountry,
  upsertGenericSetting,
} from '../services/administration.service'
import { logger } from '@/lib/logger'

async function guard<T>(op: string, run: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await run()
  } catch (error) {
    logger.error(`Unexpected error in ${op}:`, error)
    return {
      success: false,
      error: { code: ErrorCode.INTERNAL_ERROR, message: 'An unexpected error occurred' },
    }
  }
}

// settings_generic (key-value) — settings.manage
export async function listGenericSettingsAction(): Promise<ActionResult<GenericSettingDTO[]>> {
  return guard('listGenericSettingsAction', () => listGenericSettings())
}

export async function upsertGenericSettingAction(
  raw: unknown
): Promise<ActionResult<GenericSettingDTO>> {
  return guard('upsertGenericSettingAction', () => upsertGenericSetting(raw))
}

export async function deleteGenericSettingAction(
  raw: unknown
): Promise<ActionResult<{ id: string }>> {
  return guard('deleteGenericSettingAction', () => deleteGenericSetting(raw))
}

// settings_countries (CRUD) — settings.manage
export async function listCountriesAction(): Promise<ActionResult<CountryWithUsage[]>> {
  return guard('listCountriesAction', () => listCountries())
}

export async function createCountryAction(raw: unknown): Promise<ActionResult<CountryWithUsage>> {
  return guard('createCountryAction', () => createCountry(raw))
}

export async function updateCountryAction(raw: unknown): Promise<ActionResult<CountryWithUsage>> {
  return guard('updateCountryAction', () => updateCountry(raw))
}

export async function deleteCountryAction(raw: unknown): Promise<ActionResult<{ id: string }>> {
  return guard('deleteCountryAction', () => deleteCountry(raw))
}

// settings_social_networks (APPEND-ONLY: create + activation toggle; NO delete/rename) — settings.manage
export async function listSocialNetworksAction(): Promise<ActionResult<SocialNetworkWithUsage[]>> {
  return guard('listSocialNetworksAction', () => listSocialNetworks())
}

export async function createSocialNetworkAction(
  raw: unknown
): Promise<ActionResult<SocialNetworkWithUsage>> {
  return guard('createSocialNetworkAction', () => createSocialNetwork(raw))
}

export async function setSocialNetworkActiveAction(
  raw: unknown
): Promise<ActionResult<SocialNetworkWithUsage>> {
  return guard('setSocialNetworkActiveAction', () => setSocialNetworkActive(raw))
}

// roles & permissions — read: any active session (D4); write: settings.manage (Admin)
export async function rolesMatrixAction(): Promise<ActionResult<RolesMatrix>> {
  return guard('rolesMatrixAction', () => getRolesMatrix())
}

export async function setRolePermissionsAction(raw: unknown): Promise<ActionResult<RolesMatrix>> {
  return guard('setRolePermissionsAction', () => setRolePermissions(raw))
}
