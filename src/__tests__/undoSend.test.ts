import { describe, it, expect, beforeEach } from 'vitest'
import { get } from 'svelte/store'
import { undoDelayFor, preferences, loadPreferences, savePreferences } from '../lib/preferences'

describe('undoDelayFor: which sends wait for Undo', () => {
  it('an ordinary send waits the chosen seconds', () => {
    expect(undoDelayFor({ undoSendSeconds: 30 }, { pgp: false, scheduled: false })).toBe(30)
    expect(undoDelayFor({ undoSendSeconds: 5 }, { pgp: false, scheduled: false })).toBe(5)
  })
  it('off, signed or encrypted, or already scheduled: no Undo delay', () => {
    expect(undoDelayFor({ undoSendSeconds: 0 }, { pgp: false, scheduled: false })).toBeNull()
    expect(undoDelayFor({ undoSendSeconds: 30 }, { pgp: true, scheduled: false })).toBeNull()
    expect(undoDelayFor({ undoSendSeconds: 30 }, { pgp: false, scheduled: true })).toBeNull()
  })
})

describe('preferences store', () => {
  let calls: { url: string, method: string, body: unknown }[]
  beforeEach(() => {
    calls = []
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url: String(input), method: init.method || 'GET', body })
      if ((init.method || 'GET') === 'PUT') return new Response(JSON.stringify({ success: true, undoSendSeconds: body.undoSendSeconds ?? 10, trackingProtection: false, linkProtection: true, authWarnings: false, safeView: false, downloadAsk: true, downloadDir: '/srv/files', dateLocale: 'de-DE', spellcheck: false, spellLang: 'de' }), { status: 200 })
      return new Response(JSON.stringify({ undoSendSeconds: 10, trackingProtection: false, linkProtection: true, authWarnings: false, safeView: false, downloadAsk: true, downloadDir: '/srv/files', dateLocale: 'de-DE', spellcheck: false, spellLang: 'de' }), { status: 200 })
    }) as typeof fetch
  })

  it('loads from the server and saves a change there', async () => {
    await loadPreferences()
    expect(get(preferences)).toEqual({ undoSendSeconds: 10, trackingProtection: false, linkProtection: true, authWarnings: false, safeView: false, downloadAsk: true, downloadDir: '/srv/files', dateLocale: 'de-DE', spellcheck: false, spellLang: 'de', grammarCheck: false, grammarPort: 8081, keyLookup: false, conversationView: false })
    await savePreferences({ undoSendSeconds: 60 })
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { undoSendSeconds: 60 } })
    expect(get(preferences).undoSendSeconds).toBe(60)
  })
})
