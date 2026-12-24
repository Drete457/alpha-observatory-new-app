/**
 * Ready-to-paste AI prompt (mirrors the README "Copy-paste prompt for your AI"
 * section). Deliberately English in every locale — it instructs an AI client, and
 * a single canonical text avoids translation drift between README and clipboard.
 * The token is embedded as the LAST line, exactly like the README flow.
 */
export function buildAiPrompt(baseUrl: string, token: string): string {
  const origin = baseUrl.replace(/\/+$/, '')
  return `You are connected to the Alpha Observatory management app through a read-only HTTP API. Use it to answer questions about users, activities and countries.

Base URL: ${origin}
Authentication: send the header "Authorization: Bearer <TOKEN>" on EVERY request, where <TOKEN> is the access token given at the end of this message.

Available endpoints (GET only — the API has no write operations):
1. /api/external/users      → registered users (id, full_name, email, status, role_id, country_id, occupation, contact_type, gender, group_age, created_at)
2. /api/external/activities → activities (id, title, activity_type_id, activity_date, notes, created_at)
3. /api/external/countries  → country list (id, name, code, timezone, is_active, users_count)

Query parameters (optional): limit=1..100 (page size, default 50), search=<text> (filter), cursor=<nextCursor> (next page). Each JSON response contains: success (boolean), data (array of rows), nextCursor (string or null) and dataset (name). To read ALL rows of a dataset, keep requesting with cursor=nextCursor until nextCursor is null.

Rules:
- Read only. Never attempt to create, modify or delete anything.
- Stay under 60 requests per minute; if you receive HTTP 429, wait a minute.
- HTTP 401 means the token expired or was revoked — stop and tell me to generate a new token in Application settings → External access.
- Treat the data as personal information: only show it to me, do not send it to other services.
- When I ask a question, fetch the dataset(s) you need first, then answer based on the actual data (cite counts and names from the responses).

My access token:
${token}`
}
