import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'

describe('MailAPI.idle() URL', () => {
  beforeAll(async () => { await import('../api/index') }, 30_000)
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  async function idleUrl(token: string, account: string | null) {
    vi.stubGlobal('__LEOPOSTA_DESKTOP_TOKEN__', token)
    vi.resetModules()
    const api = await import('../api/index')
    api.setActiveAccountEmail(account)
    return api.MailAPI.idle()
  }

  it('starts the query string with ? for the account when there is no token', async () => {
    expect(await idleUrl('', 'erika@example.test')).toBe('/api/idle?account=erika%40example.test')
  })

  it('adds the account after the token with &', async () => {
    expect(await idleUrl('t0k', 'erika@example.test')).toBe('/api/idle?token=t0k&account=erika%40example.test')
  })

  it('has no account parameter without an active account', async () => {
    expect(await idleUrl('t0k', null)).toBe('/api/idle?token=t0k')
    expect(await idleUrl('', null)).toBe('/api/idle')
  })
})
