/** Row shape of api_access_tokens — token_hash NEVER leaves the server. */
export interface ApiAccessToken {
  id: string
  name: string
  description: string | null
  token_prefix: string
  token_hash: string
  expires_at: Date
  last_used_at: Date | null
  created_at: Date
  created_by_id: string | null
}

/** Client-facing token metadata: dates ISO, created_by resolved, hash stripped. */
export interface AccessTokenDTO {
  id: string
  name: string
  description: string | null
  token_prefix: string
  expires_at: string
  last_used_at: string | null
  created_at: string
  created_by: { id: string; full_name: string } | null
  expired: boolean
}

/** Creation result — `token` is the ONLY time the plaintext is ever returned. */
export interface CreatedAccessToken {
  token: string
  dto: AccessTokenDTO
}

/** External read API: whitelisted datasets an AI/automation client can query. */
export const EXTERNAL_DATASETS = ['users', 'activities', 'countries'] as const
export type ExternalDataset = (typeof EXTERNAL_DATASETS)[number]
