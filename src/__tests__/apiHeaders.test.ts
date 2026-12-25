import { describe, it, expect, vi, afterEach } from 'vitest'
import { apiFetch } from '../api/index'

describe('apiFetch headers', () => {
  afterEach(() => vi.unstubAllGlobals())

  function sentHeaders(init: RequestInit): Headers {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    apiFetch('/api/send', init)
    return new Headers(fetchMock.mock.calls[0][1].headers)
  }

  it('sends a single JSON content type when the caller also sets one', () => {
    const h = sentHeaders({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(h.get('content-type')).toBe('application/json')
  })

  it('lets a caller override the content type instead of appending to it', () => {
    const h = sentHeaders({ headers: { 'content-type': 'text/plain' } })
    expect(h.get('content-type')).toBe('text/plain')
  })

  it('in a browser marks the request as its own and holds no token', () => {
    const h = sentHeaders({})
    expect(h.get('x-leoposta-client')).toBe('1')
    expect(h.has('x-leoposta-token')).toBe(false)
  })
})
