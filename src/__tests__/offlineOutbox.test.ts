import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { IDBDatabase as FDBDatabase } from 'fake-indexeddb'
import { setActiveAccountEmail } from '../api'
import { addQueuedMessage, discardQueuedMessage, firstTriedAt, flushQueue, getQueuedMessages, holdQueuedMessage, releaseHeldMessages, sendAgain, queueCount, QUEUE_CHANGED } from '../lib/offlineQueue'
import { fakeLocks, freshIndexedDB, setFetch, fetchMock, type SentBody, type TestInit, parseBody } from './helpers'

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

  it('keeps the original account and retries the draft cleanup before delivering a queued take-back', async () => {
    const account = 'original@example.test'
    setActiveAccountEmail('other@example.test')
    await addQueuedMessage(draft({ account, draftSaveId: 'old-save' }))
    const requests: string[] = []
    setFetch(async (url, init) => {
      requests.push([init?.method, url, init?.headers?.['x-account']].join(' '))
      if (requests.length === 1) throw new Error('offline')
      return { ok: true, status: 200, json: async () => ({ success: true }) }
    })
    const cleanup = 'DELETE /api/drafts/by-save/old-save ' + account
    expect(await flushQueue()).toEqual({ sent: 0, failed: 1 })
    expect(requests).toEqual([cleanup])
    expect(await getQueuedMessages()).toMatchObject([{ account, draftSaveId: 'old-save' }])
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
    expect(requests).toEqual([cleanup, cleanup, 'POST /api/send ' + account])
    expect(await queueCount()).toBe(0)
  })

  it('persists only the pending cleanup when a queued take-back is discarded before reconnecting', async () => {
    const account = 'original@example.test'
    await addQueuedMessage(draft({ account, draftSaveId: 'original-save' }))
    const [queued] = await getQueuedMessages()
    await discardQueuedMessage(queued.id!)
    expect(await getQueuedMessages()).toEqual([])
    expect(await queueCount()).toBe(0)
    const pending = await new Promise<unknown[]>((resolve, reject) => {
      const request = indexedDB.open('leoposta-queue')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const tx = request.result.transaction('draft-cleanup')
        const rows = tx.objectStore('draft-cleanup').getAll()
        tx.oncomplete = () => { request.result.close(); resolve(rows.result) }
        tx.onabort = () => { request.result.close(); reject(tx.error) }
      }
    })
    expect(pending).toEqual([{ id: queued.id, draftSaveId: 'original-save', account }])
    const requests: string[] = []
    setFetch(async (url, init) => {
      requests.push([init?.method, url, init?.headers?.['x-account']].join(' '))
      if (requests.length === 1) throw new Error('offline')
      return { ok: true, status: 200, json: async () => ({ success: true }) }
    })
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0, draftCleanupPending: 1 })
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0 })
    await flushQueue()
    const cleanup = 'DELETE /api/drafts/by-save/original-save ' + account
    expect(requests).toEqual([cleanup, cleanup])
  })

  it('does not send an outbox item discarded while removing its original draft', async () => {
    await addQueuedMessage(draft({ draftSaveId: 'original-save' }))
    const [queued] = await getQueuedMessages()
    const methods: string[] = []
    setFetch(async (_url, init) => {
      methods.push(init?.method ?? '')
      await discardQueuedMessage(queued.id!)
      return { ok: true, status: 200, json: async () => ({ success: true }) }
    })
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0 })
    expect(methods).toEqual(['DELETE'])
    expect(await queueCount()).toBe(0)
  })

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
    expect(await flushQueue(), 'its editor is still open').toEqual({ sent: 0, failed: 0 })
    await holdQueuedMessage(held.id!, false)
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
    expect(sends.map((x) => x.subject)).toEqual(['free', 'held'])
    expect(await queueCount()).toBe(0)
  })

  it('holding a message that was discarded meanwhile does not bring it back', async () => {
    await addQueuedMessage(draft())
    const [m] = await getQueuedMessages()
    await discardQueuedMessage(m.id!)
    await expect(holdQueuedMessage(m.id!, true)).rejects.toThrow('no longer in the outbox')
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
      if (mode === 'readwrite' && !refused && fetchMock().mock.calls.length > 0) {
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
      if (mode === 'readwrite' && !refused && fetchMock().mock.calls.length > 0) {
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
  const { request } = fakeLocks()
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
    expect(request.mock.calls.filter(([name]) => name === 'leoposta-outbox')).toHaveLength(2)
  } finally {
    release()
    await both
    vi.unstubAllGlobals()
  }
  expect(send).toHaveBeenCalledTimes(1)
})

describe('a message open in Compose in another window', () => {
  type Queue = typeof import('../lib/offlineQueue')
  let locks: ReturnType<typeof fakeLocks>
  let other: Queue
  const item = { to: ['anna@example.test'], subject: 'Edited', body: 'b', createdAt: new Date().toISOString() }
  beforeEach(async () => {
    globalThis.indexedDB = freshIndexedDB()
    locks = fakeLocks()
    vi.stubGlobal('navigator', { locks })
    setFetch(vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true }) })))
    vi.resetModules()
    other = await import('../lib/offlineQueue')
    await other.addQueuedMessage(item)
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const idOf = async () => (await getQueuedMessages())[0].id!

  it('stays held and unsent when this window starts and flushes, and cannot be opened twice', async () => {
    const id = await idOf()
    await other.holdQueuedMessage(id, true)
    await releaseHeldMessages()
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0 })
    expect((await getQueuedMessages())[0].held).toBe(true)
    expect(fetchMock()).not.toHaveBeenCalled()
    await expect(holdQueuedMessage(id, true)).rejects.toThrow('open in another window')
    await other.holdQueuedMessage(id, false)
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
  })

  it('is recovered when that window is gone', async () => {
    const id = await idOf()
    await other.holdQueuedMessage(id, true)
    vi.stubGlobal('navigator', { locks: fakeLocks() })
    await releaseHeldMessages()
    expect((await getQueuedMessages())[0].held).toBeUndefined()
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
  })

  it('without Web Locks it is never released by itself, and Edit gets it back', async () => {
    const id = await idOf()
    await other.holdQueuedMessage(id, true)
    vi.stubGlobal('navigator', {})
    await releaseHeldMessages()
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0 })
    expect((await getQueuedMessages())[0].held).toBe(true)
    await holdQueuedMessage(id, true)
    await holdQueuedMessage(id, false)
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
  })

  it('is free again when its editor closes, also if that could not be written, and the error is passed on', async () => {
    const id = await idOf()
    await other.holdQueuedMessage(id, true)
    const broken = vi.spyOn(FDBDatabase.prototype, 'transaction').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
    await expect(other.holdQueuedMessage(id, false)).rejects.toThrow('quota')
    broken.mockRestore()
    expect((await getQueuedMessages())[0].held).toBe(true)
    expect(await flushQueue()).toEqual({ sent: 1, failed: 0 })
  })

  it('cannot be opened while it is being sent', async () => {
    const id = await idOf()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    setFetch(vi.fn(async () => { await gate; return { ok: true, status: 200, json: async () => ({ success: true }) } }))
    const flush = other.flushQueue()
    await vi.waitFor(() => expect(fetchMock()).toHaveBeenCalled())
    await expect(holdQueuedMessage(id, true)).rejects.toThrow('being sent')
    release()
    expect(await flush).toEqual({ sent: 1, failed: 0 })
    expect(await queueCount()).toBe(0)
  })
})

describe('a send whose answer was lost', () => {
  const item = { to: ['anna@example.test'], subject: 'Lost', body: 'b', createdAt: new Date().toISOString() }
  const bodies = () => fetchMock().mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>)
  const reply = (status: number, data: unknown) => ({ ok: status < 400, status, json: async () => data })
  beforeEach(() => { globalThis.indexedDB = freshIndexedDB() })

  it('is asked about with the same id and the time of the first attempt', async () => {
    await addQueuedMessage(item)
    setFetch(vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    expect(await flushQueue()).toEqual({ sent: 0, failed: 1 })
    expect(await flushQueue()).toEqual({ sent: 0, failed: 1 })
    const [first, second] = bodies()
    expect(first.sendId).toMatch(/^[A-Za-z0-9-]{8,64}$/)
    expect(first.attemptedAt).toBeUndefined()
    expect(second.sendId).toBe(first.sendId)
    expect(Number.isFinite(Date.parse(String(second.attemptedAt)))).toBe(true)
  })

  it('waits for the user when the server cannot tell, and goes out once after "send again"', async () => {
    await addQueuedMessage(item)
    setFetch(vi.fn(async () => reply(409, { error: 'It may already have been sent.', code: 'send_unknown' })))
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0, unsure: 1 })
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0 })
    expect(bodies()).toHaveLength(1)
    const [kept] = await getQueuedMessages()
    expect([kept.unsure, kept.lastError]).toEqual(['send_unknown', 'It may already have been sent.'])
    await sendAgain(kept.id!)
    setFetch(vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await flushQueue()
    await flushQueue()
    expect(bodies().map((b) => [b.sendId, b.resend]), 'the permission counts for one attempt').toEqual([[kept.sendId, true], [kept.sendId, undefined]])
  })

  it('a clear refusal is a fresh start', async () => {
    await addQueuedMessage(item)
    setFetch(vi.fn(async () => reply(400, { error: 'Nope' })))
    await flushQueue()
    expect((await getQueuedMessages())[0].attemptedAt).toBeUndefined()
  })

  it('a refusal does not wipe the mark of an earlier attempt whose answer was lost', async () => {
    await addQueuedMessage(item)
    setFetch(vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await flushQueue()
    const [{ attemptedAt }] = await getQueuedMessages()
    setFetch(vi.fn(async () => reply(500, { error: 'Nope' })))
    await flushQueue()
    expect(attemptedAt).toBeTruthy()
    expect((await getQueuedMessages())[0].attemptedAt).toBe(attemptedAt)
  })

  it.each([['tried', { lastAttemptAt: new Date().toISOString() }], ['queued', {}]])('a message an older version %s counts as tried before any record of sends', async (_what, extra) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open('leoposta-queue', 2)
      req.onupgradeneeded = () => { req.result.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true }) }
      req.onsuccess = () => resolve(req.result)
    })
    await new Promise<void>((resolve) => {
      const tx = db.transaction('outbox', 'readwrite')
      tx.objectStore('outbox').add({ ...item, ...extra })
      tx.oncomplete = () => resolve()
    })
    db.close()
    expect(firstTriedAt((await getQueuedMessages())[0])).toBe('1970-01-01T00:00:00.000Z')
    setFetch(vi.fn(async () => reply(200, { success: true })))
    await flushQueue()
    expect(bodies()[0].attemptedAt).toBe('1970-01-01T00:00:00.000Z')
  })
})

it('every database connection is closed again, also after an error', async () => {
  globalThis.indexedDB = freshIndexedDB()
  await queueCount()
  const opened = vi.spyOn(FDBDatabase.prototype, 'transaction')
  const closed = vi.spyOn(FDBDatabase.prototype, 'close')
  try {
    await addQueuedMessage({ to: ['anna@example.test'], subject: 's', body: 'b', createdAt: '' })
    const [{ id }] = await getQueuedMessages()
    await holdQueuedMessage(id!, true)
    await holdQueuedMessage(id!, false)
    await queueCount()
    await discardQueuedMessage(id!)
    expect(opened.mock.calls.length).toBeGreaterThan(5)
    expect(closed).toHaveBeenCalledTimes(opened.mock.calls.length)
    opened.mockImplementationOnce(() => { throw new DOMException('gone', 'InvalidStateError') })
    await expect(queueCount()).rejects.toThrow('gone')
    expect(closed).toHaveBeenCalledTimes(opened.mock.calls.length)
  } finally {
    vi.restoreAllMocks()
  }
})
