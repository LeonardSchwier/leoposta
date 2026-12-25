import { describe, it, expect, afterEach } from 'vitest'
import { apiFetch, MailAPI, setActiveAccountEmail } from '../api'
import { setFetch, type TestInit } from './helpers'

describe('authHeaders merging', () => {
  const orig = globalThis.fetch
  afterEach(() => { globalThis.fetch = orig; setActiveAccountEmail(null) })

  function capture(): { headers: () => Headers } {
    let init: TestInit | undefined
    setFetch((_: string, i?: TestInit) => {
      init = i
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) })
    })
    return { headers: () => new Headers(init?.headers) }
  }

  it('a caller-supplied Content-Type replaces the default instead of being appended', async () => {
    const c = capture()
    await apiFetch('/api/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(c.headers().get('content-type')).toBe('application/json')
  })

  it('keeps the client and account headers on the drafts call', async () => {
    setActiveAccountEmail('me@example.test')
    const c = capture()
    await MailAPI.saveDraft({ subject: 'x' })
    expect(c.headers().get('content-type')).toBe('application/json')
    expect(c.headers().get('x-account')).toBe('me@example.test')
    expect(c.headers().get('x-leoposta-client')).toBe('1')
  })
})
