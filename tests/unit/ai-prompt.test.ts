import { describe, expect, it } from 'vitest'
import { buildAiPrompt } from '@/features/administration/lib/ai-prompt'

describe('buildAiPrompt (copy-prompt button payload)', () => {
  const TOKEN = 'aoat_TESTTOKEN_abcdefghijklmnopqrstuvwxyz012345'

  it('embeds the token as the LAST line (README flow parity)', () => {
    const prompt = buildAiPrompt('https://observatory.example.org', TOKEN)
    const lines = prompt.trimEnd().split('\n')
    expect(lines[lines.length - 1]).toBe(TOKEN)
    expect(prompt).toContain('My access token:')
    // exactly one occurrence — no accidental duplication
    expect(prompt.split(TOKEN).length - 1).toBe(1)
  })

  it('uses the canonical origin without trailing slashes', () => {
    const prompt = buildAiPrompt('https://observatory.example.org///', TOKEN)
    expect(prompt).toContain('Base URL: https://observatory.example.org\n')
  })

  it('documents all three read-only datasets and the auth header contract', () => {
    const prompt = buildAiPrompt('https://example.org', TOKEN)
    expect(prompt).toContain('/api/external/users')
    expect(prompt).toContain('/api/external/activities')
    expect(prompt).toContain('/api/external/countries')
    expect(prompt).toContain('Authorization: Bearer <TOKEN>')
    expect(prompt).toContain('Read only')
    expect(prompt).toContain('60 requests per minute')
  })
})
