/**
 * Node-project test setup (unit + integration).
 *
 * Anti-bot isolation: the .env may carry REAL Turnstile keys (production hardening).
 * Integration tests submit fake tokens ('tok') and must never depend on Cloudflare
 * network calls — placeholder secret + the EXPLICIT dev bypass
 * (fail-open requires ANTIBOT_DEV_BYPASS=1, never implicit from NODE_ENV).
 * Real-siteverify behaviour is covered by dedicated unit tests that stub fetch and
 * set their own env values.
 */
process.env.TURNSTILE_SECRET_KEY = 'replace-with-turnstile-secret'
process.env.ANTIBOT_DEV_BYPASS = '1'
