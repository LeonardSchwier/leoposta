import { describe, it, expect, beforeEach, vi } from 'vitest'
import { IDBDatabase as FDBDatabase } from 'fake-indexeddb'
import { setActiveAccountEmail } from '../api'
import { addQueuedMessage, discardQueuedMessage, flushQueue, getQueuedMessages, holdQueuedMessage, releaseHeldMessages, queueCount, QUEUE_CHANGED } from '../lib/offlineQueue'
import { freshIndexedDB, setFetch, fetchMock, type SentBody, type TestInit, parseBody } from './helpers'

describe('offline outbox', () => {
  beforeEach(() => {
    globalThis.indexedDB = freshIndexedDB()
    setActiveAccountEmail(null)
  })

  const draft = (extra: Record<string, unknown> = {}) => ({
    to: ['a@x.test'], subject: 's', body: 'b', createdAt: new Date().toISOString(), ...extra
  })

  function recordSends(answer: () => { ok: boolean; status: number; json: () => Promise<unknown> } = () => ({ ok: true, status: 200, json: async () => ({ success: true }) })) {
    const sends: Array<{ account: string | undefined; subject: string }> = []
    setFetch(vi.fn(async (_u: string, init?: TestInit) => {
      sends.push({ account: init?.headers?.['x-account'], subject: parseBody(init).subject })
      return answer()
    }))
    return sends
  }

  it('a message held for editing in Compose is not sent by a flush until it is released', async () => {
    await addQueuedMessage(draft({ subject: 'held' }))
    await addQueuedMessage(draft({ subject: 'free' }))
    const held = (await getQueuedMessages()).find((m) => m.subject === 'held')!
    await holdQueuedMessage(held.id!, true)
    const sends = recordSends()
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
    expect(sends.map((x) => x.subject)).toEqual(['free'])
    expect((await getQueuedMessages()).map((m) => [m.subject, m.held])).toEqual([['held', true]])
    await releaseHeldMessages()
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
    expect(sends.map((x) => x.subject)).toEqual(['free', 'held'])
    expect(await queueCount()).toBe(0)
  })

  it('holding a message that was discarded meanwhile does not bring it back', async () => {
    await addQueuedMessage(draft())
    const [m] = await getQueuedMessages()
    await discardQueuedMessage(m.id!)
    await holdQueuedMessage(m.id!, true)
    expect(await queueCount()).toBe(0)
  })

  it('reports partial refusal without sending to accepted recipients again', async () => {
    await addQueuedMessage(draft({ to: ['one@example.test', 'two@example.test'] }))
    const sends = recordSends(() => ({ ok: true, status: 200, json: async () => ({ success: true, rejected: ['two@example.test'] }) }))
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0, rejected: ['two@example.test'] })
    await flushQueue()
    expect(sends).toHaveLength(1)
  })

  it('does not send a stale snapshot when the check for edits or discards fails', async () => {
    await addQueuedMessage(draft())
    const sends = recordSends()
    const original = FDBDatabase.prototype.transaction
    const spy = vi.spyOn(FDBDatabase.prototype, 'transaction')
      .mockImplementationOnce(original)
      .mockImplementationOnce(() => { throw new Error('Read failed') })
    try {
      expect(await flushQueue()).toEqual({ sent: 0, failed: 1 })
      expect(sends).toHaveLength(0)
    } finally {
      spy.mockRestore()
    }
    expect(await queueCount()).toBe(1)
  })

  it('overlapping flushes send each queued message once', async () => {
    await addQueuedMessage({ to: ['a@x.test'], subject: 's', body: 'b', inReplyTo: '<p@x>', createdAt: new Date().toISOString() })
    const bodies: SentBody[] = []
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    setFetch(vi.fn(async (_u: string, init?: TestInit) => {
      bodies.push(parseBody(init))
      await held
      return { ok: true, status: 200, json: async () => ({ success: true }) }
    }))
    const flushes = Promise.all([flushQueue(), flushQueue()])
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    release()
    const [a, b] = await flushes
    expect(bodies).toHaveLength(1)
    expect(bodies[0].inReplyTo).toBe('<p@x>')
    expect(a).toEqual({ sent: 1, failed: 0 })
    expect(b).toEqual(a)
    expect(await queueCount()).toBe(0)
  })

  it('remembers the account a message was queued under', async () => {
    setActiveAccountEmail('erika@example.test')
    await addQueuedMessage(draft())
    const [queued] = await getQueuedMessages()
    expect(queued!.account).toBe('erika@example.test')
  })

  it('sends a queued message from the account it was queued under, not the active one', async () => {
    setActiveAccountEmail('erika@example.test')
    await addQueuedMessage(draft({ subject: 'from erika' }))
    setActiveAccountEmail('max@example.test')
    await addQueuedMessage(draft({ subject: 'from max' }))
    setActiveAccountEmail('lena@example.test')
    const sends = recordSends()
    expect(await flushQueue()).toEqual({ sent: 2, failed: 0 })
    expect(sends).toEqual([
      { account: 'erika@example.test', subject: 'from erika' },
      { account: 'max@example.test', subject: 'from max' }
    ])
    expect(sends.some((s) => s.account === 'lena@example.test')).toBe(false)
  })

  it('an explicit account on the message wins over the active one', async () => {
    setActiveAccountEmail('max@example.test')
    await addQueuedMessage(draft({ account: 'erika@example.test' }))
    const sends = recordSends()
    await flushQueue()
    expect(sends.map((s) => s.account)).toEqual(['erika@example.test'])
  })

  it('a message queued before accounts were recorded still goes out under the active account', async () => {
    await addQueuedMessage(draft())
    setActiveAccountEmail('max@example.test')
    const sends = recordSends()
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
    expect(sends.map((s) => s.account)).toEqual(['max@example.test'])
  })

  it('keeps the message queued when its account is gone and the server refuses it', async () => {
    setActiveAccountEmail('erika@example.test')
    await addQueuedMessage(draft())
    setActiveAccountEmail('max@example.test')
    const sends = recordSends(() => ({ ok: false, status: 400, json: async () => ({ error: 'No account configured' }) }))
    expect(await flushQueue()).toEqual({ sent: 0, failed: 1 })
    expect(sends.map((s) => s.account)).toEqual(['erika@example.test'])
    expect(await queueCount()).toBe(1)
  })
})

describe('a queued message that fails', () => {
  beforeEach(() => {
    globalThis.indexedDB = freshIndexedDB()
    setActiveAccountEmail(null)
  })
  const draft = (extra: Record<string, unknown> = {}) => ({
    to: ['a@x.test'], subject: 's', body: 'b', createdAt: new Date().toISOString(), ...extra
  })
  const answer = (status: number, body: unknown) => () => ({
    ok: status < 400, status, json: async () => body
  })
  function fetchReturns(make: () => unknown) {
    setFetch(vi.fn(async () => make()))
  }

  it("records the server's reason and when it was tried, and keeps the message", async () => {
    await addQueuedMessage(draft())
    fetchReturns(answer(400, { error: 'No account configured' }))
    expect(await flushQueue()).toEqual({ sent: 0, failed: 1 })
    const [m] = await getQueuedMessages()
    expect(m!.lastError).toBe('No account configured')
    expect(Number.isNaN(Date.parse(m!.lastAttemptAt!))).toBe(false)
  })

  it('names the HTTP status when the answer has no error text or is not JSON', async () => {
    await addQueuedMessage(draft())
    fetchReturns(() => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <') } }))
    await flushQueue()
    expect((await getQueuedMessages())[0]!.lastError).toBe('HTTP 502')
    fetchReturns(answer(500, {}))
    await flushQueue()
    expect((await getQueuedMessages())[0]!.lastError).toBe('HTTP 500')
  })

  it('says the server could not be reached when the request itself fails', async () => {
    await addQueuedMessage(draft())
    setFetch(vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await flushQueue()
    expect((await getQueuedMessages())[0]!.lastError).toBe('Could not reach the server')
  })

  it('keeps an overlong server error readable', async () => {
    await addQueuedMessage(draft())
    fetchReturns(answer(500, { error: 'x'.repeat(5000) }))
    await flushQueue()
    expect((await getQueuedMessages())[0]!.lastError!.length).toBeLessThanOrEqual(300)
  })

  it('is sent and removed on a later try, with no error left behind', async () => {
    await addQueuedMessage(draft())
    fetchReturns(answer(500, { error: 'Temporary failure' }))
    await flushQueue()
    fetchReturns(answer(200, { success: true }))
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
    expect(await getQueuedMessages()).toEqual([])
  })

  it('says so when the server accepted it but the outbox could not be cleaned', async () => {
    await addQueuedMessage(draft())
    fetchReturns(answer(200, { success: true }))
    const realTransaction = FDBDatabase.prototype.transaction
    let refused = false
    vi.spyOn(FDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, store: string | Iterable<string>, mode?: IDBTransactionMode) {
      if (mode === 'readwrite' && !refused) {
        refused = true
        throw new DOMException('quota', 'QuotaExceededError')
      }
      return realTransaction.call(this, store, mode)
    })
    try {
      expect(await flushQueue()).toEqual({ sent: 0, failed: 1 })
    } finally {
      vi.restoreAllMocks()
    }
    const [stuck] = await getQueuedMessages()
    expect(stuck!.lastError).toBe('Sent, but it could not be removed from the outbox')
    expect(Number.isNaN(Date.parse(stuck!.sentAt!))).toBe(false)
  })

  it('is never sent a second time once the server accepted it, and is cleaned up on the next flush', async () => {
    await addQueuedMessage(draft())
    fetchReturns(answer(200, { success: true }))
    const realTransaction = FDBDatabase.prototype.transaction
    let refused = false
    vi.spyOn(FDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, store: string | Iterable<string>, mode?: IDBTransactionMode) {
      if (mode === 'readwrite' && !refused) {
        refused = true
        throw new DOMException('quota', 'QuotaExceededError')
      }
      return realTransaction.call(this, store, mode)
    })
    try {
      await flushQueue()
    } finally {
      vi.restoreAllMocks()
    }
    expect(fetchMock().mock.calls).toHaveLength(1)
    fetchReturns(answer(200, { success: true }))
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0 })
    expect(fetchMock().mock.calls).toHaveLength(0)
    expect(await getQueuedMessages()).toEqual([])
  })

  it('does not touch the other messages of the same flush', async () => {
    await addQueuedMessage(draft({ subject: 'bad' }))
    await addQueuedMessage(draft({ subject: 'good' }))
    setFetch(vi.fn(async (_u: string, init?: TestInit) =>
      parseBody(init).subject === 'bad' ? answer(400, { error: 'Nope' })() : answer(200, { success: true })()))
    expect(await flushQueue()).toEqual({ sent: 1, failed: 1 })
    const left = await getQueuedMessages()
    expect(left.map((m) => m.subject)).toEqual(['bad'])
    expect(left[0]!.lastError).toBe('Nope')
  })
})

describe('discarding a queued message', () => {
  beforeEach(() => {
    globalThis.indexedDB = freshIndexedDB()
    setActiveAccountEmail(null)
  })
  const draft = (subject: string) => ({
    to: ['a@x.test'], subject, body: 'b', createdAt: new Date().toISOString()
  })

  it('removes it and tells the badge', async () => {
    await addQueuedMessage(draft('one'))
    await addQueuedMessage(draft('two'))
    const [first] = await getQueuedMessages()
    const changed = vi.fn()
    const g = globalThis as unknown as { window?: EventTarget }
    g.window = new EventTarget()
    g.window.addEventListener(QUEUE_CHANGED, changed)
    try {
      await discardQueuedMessage(first!.id!)
    } finally {
      delete g.window
    }
    expect((await getQueuedMessages()).map((m) => m.subject)).toEqual(['two'])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('is a no-op for an id that is already gone', async () => {
    await discardQueuedMessage(12345)
    expect(await queueCount()).toBe(0)
  })

  it('is not sent by a flush that is already running', async () => {
    await addQueuedMessage(draft('first'))
    await addQueuedMessage(draft('second'))
    const [, second] = await getQueuedMessages()
    const sent: string[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    setFetch(vi.fn(async (_u: string, init?: TestInit) => {
      const subject = parseBody(init).subject
      sent.push(subject)
      if (subject === 'first') await gate
      return { ok: true, status: 200, json: async () => ({ success: true }) }
    }))
    const flushing = flushQueue()
    await vi.waitFor(() => expect(sent).toEqual(['first']))
    await discardQueuedMessage(second!.id!)
    release()
    expect(await flushing).toEqual({ sent: 1, failed: 0 })
    expect(sent).toEqual(['first'])
  })

  it('is not undone by the failure of the attempt that was in flight', async () => {
    await addQueuedMessage(draft('only'))
    const [only] = await getQueuedMessages()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    setFetch(vi.fn(async () => {
      await gate
      return { ok: false, status: 500, json: async () => ({ error: 'Boom' }) }
    }))
    const flushing = flushQueue()
    await vi.waitFor(() => expect(fetchMock().mock.calls.length).toBe(1))
    await discardQueuedMessage(only!.id!)
    release()
    await flushing
    expect(await getQueuedMessages()).toEqual([])
  })
})

it('independent tabs serialize outbox reads and delivery with the browser lock', async () => {
  globalThis.indexedDB = freshIndexedDB()
  await addQueuedMessage({ to: ['one@example.test'], subject: 'Shared', body: 'Test', createdAt: new Date().toISOString() })
  vi.resetModules()
  const other = await import('../lib/offlineQueue')
  let tail: Promise<unknown> = Promise.resolve()
  const request = vi.fn((_name: string, run: () => Promise<unknown>) => {
    tail = tail.then(run)
    return tail
  })
  vi.stubGlobal('navigator', { locks: { request } })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const send = vi.fn(async () => {
    await gate
    return { ok: true, status: 200, json: async () => ({ success: true }) }
  })
  setFetch(send)
  const both = Promise.all([flushQueue(), other.flushQueue()])
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalled())
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[0][0]).toBe(request.mock.calls[1][0])
  } finally {
    release()
    await both
    vi.unstubAllGlobals()
  }
  expect(send).toHaveBeenCalledTimes(1)
})
