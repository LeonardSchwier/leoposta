import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { hasSession, signIn, takeLinkToken, tokenFrom } from '../lib/session'

type Call = { method: string, token: string | null }
let calls: Call[]
function answer(status: (call: Call) => number) {
  calls = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const call = { method: init.method ?? 'GET', token: new Headers(init.headers).get('x-leoposta-token') }
    calls.push(call)
    return new Response('{}', { status: status(call) })
  })
}

beforeEach(() => history.replaceState(null, '', '/?platform=macos'))
afterEach(() => vi.unstubAllGlobals())

describe('session', () => {
  it('reads the token from a link or from the bare token', () => {
    expect(tokenFrom(' http://localhost:3001/#token=a%2Db ')).toBe('a-b')
    expect(tokenFrom(' abc ')).toBe('abc')
    expect(tokenFrom('http://localhost:3001/#token=%E0%A4%A')).toBe('')
  })
  it('takes the token out of the address at once and keeps the rest', () => {
    location.hash = '#token=abc'
    expect(takeLinkToken()).toBe('abc')
    expect(location.pathname + location.search + location.hash).toBe('/?platform=macos')
    expect(takeLinkToken()).toBe('')
  })
  it('signs in with the link', async () => {
    location.hash = '#token=abc'
    answer(() => 200)
    expect(await hasSession()).toBe(true)
    expect(calls).toEqual([{ method: 'POST', token: 'abc' }])
  })
  it('an outdated link does not end a session that is still open', async () => {
    location.hash = '#token=old'
    answer((c) => (c.token ? 401 : 200))
    expect(await hasSession()).toBe(true)
  })
  it('is signed out on 401, but not when the server cannot be reached: the offline app still opens', async () => {
    answer(() => 401)
    expect(await hasSession()).toBe(false)
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline') })
    expect(await hasSession()).toBe(true)
  })
  it('names why a sign-in failed', async () => {
    answer(() => 429)
    expect(await signIn('abc')).toBe('limited')
    answer(() => 401)
    expect(await signIn('abc')).toBe('wrong')
    expect(await signIn('ä b')).toBe('wrong')
    expect(calls).toHaveLength(1)
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline') })
    expect(await signIn('abc')).toBe('unreachable')
  })
})
