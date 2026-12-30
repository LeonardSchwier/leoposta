import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount } from 'svelte'
import { IDBDatabase as FDBDatabase } from 'fake-indexeddb'
import Compose from '../components/Compose.svelte'
import Outbox from '../components/Outbox.svelte'
import ScheduledMail from '../components/ScheduledMail.svelte'
import { addQueuedMessage, flushQueue, getQueuedMessages, holdQueuedMessage } from '../lib/offlineQueue'
import { openInCompose } from '../lib/reopenInCompose'
import { clearCompose, getState, setComposing } from '../store'
import { freshIndexedDB, mountWith } from './helpers'

type Answer = () => Response
const answer = (status: number, data: unknown): Answer => () => new Response(JSON.stringify(data), { status })
const lost: Answer = () => { throw new TypeError('Failed to fetch') }
const UNKNOWN = answer(409, { error: 'It may already have been sent.', code: 'send_unknown' })

let sends: Record<string, unknown>[] = []
let saves: Record<string, unknown>[] = []
let others: { url: string, method: string, body: string }[] = []
let sendAnswers: Answer[] = []
let saveAnswers: Answer[] = []
let scheduled: Record<string, unknown>[] = []
let detail: Record<string, unknown> = {}
let target: HTMLElement
let mounted: Record<string, unknown> | null = null

beforeEach(() => {
  globalThis.indexedDB = freshIndexedDB()
  clearCompose()
  setComposing(false)
  sends = []; saves = []; others = []; sendAnswers = []; saveAnswers = []; scheduled = []
  target = document.body.appendChild(document.createElement('div'))
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const body = String(init.body ?? '')
    if (url.endsWith('/api/send')) { sends.push(JSON.parse(body)); return (sendAnswers.shift() ?? answer(200, { success: true }))() }
    if (url.endsWith('/api/drafts')) { saves.push(JSON.parse(body)); return (saveAnswers.shift() ?? answer(200, { success: true, folder: 'Drafts', uid: 7 }))() }
    if (url.includes('/api/scheduled')) {
      others.push({ url, method: init.method ?? 'GET', body })
      return answer(200, init.method ? { success: true } : url.endsWith('/api/scheduled') ? { messages: scheduled } : detail)()
    }
    return answer(200, { connected: true, signature: { enabled: false, text: '' } })()
  }) as typeof fetch
})
afterEach(() => {
  if (mounted) unmount(mounted)
  mounted = null
  target.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const button = (text: string) => [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
async function press(text: string) {
  await vi.waitFor(() => expect(button(text)?.disabled).toBe(false))
  button(text)!.click()
}
function compose() {
  openInCompose({ to: ['anna@example.test'], subject: 'Plan', body: 'Text' }, {})
  mounted = mountWith(Compose, target, { onClose: () => {} })
}

describe('Compose', () => {
  it('repeats a send whose answer was lost with the same id, and sends again only after the question', async () => {
    sendAnswers = [lost, UNKNOWN, UNKNOWN]
    compose()
    await press('Send')
    await vi.waitFor(() => expect(target.textContent).toContain('Could not send'))
    await press('Send')
    await vi.waitFor(() => expect(target.querySelector('[role="dialog"][aria-label="Send this message again?"]')?.textContent).toContain('It may already have been sent.'))
    await press('Keep editing')
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Send this message again?"]')).toBeNull())
    await press('Send')
    await press('Send again')
    await vi.waitFor(() => expect(getState().isComposing).toBe(false))
    expect(sends.map((s) => s.resend)).toEqual([undefined, undefined, undefined, true])
    expect(new Set(sends.map((s) => s.sendId)).size).toBe(1)
    expect(sends.map((s) => typeof s.attemptedAt)).toEqual(['undefined', 'string', 'string', 'string'])
  })

  it('a refusal does not wipe the mark of an earlier attempt whose answer was lost', async () => {
    sendAnswers = [lost, answer(500, { error: 'Nope' })]
    compose()
    for (let n = 1; n <= 3; n += 1) {
      await press('Send')
      await vi.waitFor(() => expect(sends).toHaveLength(n))
    }
    expect(sends[1].attemptedAt).toBeTruthy()
    expect(sends[2].attemptedAt).toBe(sends[1].attemptedAt)
  })

  it('says so when closing the editor of a queued message could not be written down', async () => {
    const alert = vi.fn()
    vi.stubGlobal('alert', alert)
    await addQueuedMessage({ to: ['anna@example.test'], subject: 'Plan', body: 'b', createdAt: new Date().toISOString() })
    const [m] = await getQueuedMessages()
    await holdQueuedMessage(m.id!, true)
    openInCompose(m, { outboxId: m.id })
    mounted = mountWith(Compose, target, { onClose: () => {} })
    await vi.waitFor(() => expect(button('Send')).toBeTruthy())
    const broken = vi.spyOn(FDBDatabase.prototype, 'transaction').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
    unmount(mounted)
    mounted = null
    await vi.waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining('quota')))
    broken.mockRestore()
  })

  it('the message an offline window queues keeps the id of the attempt that was cut off', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    sendAnswers = [lost]
    compose()
    await press('Send')
    await vi.waitFor(() => expect(getState().isComposing).toBe(false))
    const [queued] = await getQueuedMessages()
    expect(queued.sendId).toBe(sends[0].sendId)
    await flushQueue()
    expect([sends[1].sendId, sends[1].attemptedAt]).toEqual([sends[0].sendId, queued.attemptedAt])
    expect(await getQueuedMessages()).toEqual([])
  })

  it('a draft saved again after a lost answer names the earlier save, so its copy is replaced', async () => {
    vi.stubGlobal('alert', vi.fn())
    saveAnswers = [lost]
    compose()
    const save = () => [...target.querySelectorAll('button')].find((b) => /Save Draft/i.test(b.textContent ?? '') || /Save Draft/i.test(b.getAttribute('aria-label') ?? ''))!
    await vi.waitFor(() => expect(save()).toBeTruthy())
    save().click()
    await vi.waitFor(() => expect(alert).toHaveBeenCalled())
    save().click()
    await vi.waitFor(() => expect(saves).toHaveLength(2))
    expect(saves[0].replaceSaves).toBeUndefined()
    expect(saves[1].replaceSaves).toEqual([saves[0].saveId])
    expect(saves[1].saveId).not.toBe(saves[0].saveId)
  })
})

describe('A mail cancelled in Scheduled mail', () => {
  const WITHDRAWN = answer(409, { error: 'This message was cancelled.', code: 'withdrawn' })
  it('is not sent by Compose or by the outbox until the user confirms it', async () => {
    sendAnswers = [WITHDRAWN]
    compose()
    await press('Send')
    await vi.waitFor(() => expect(target.querySelector('[aria-label="Send the cancelled message?"]')?.textContent).toContain('was cancelled'))
    await press('Send anyway')
    await vi.waitFor(() => expect(getState().isComposing).toBe(false))
    expect(sends.map((s) => s.resend)).toEqual([undefined, true])
    unmount(mounted!)

    await addQueuedMessage({ to: ['anna@example.test'], subject: 'Plan', body: 'b', createdAt: new Date().toISOString() })
    sendAnswers = [WITHDRAWN]
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0, unsure: 1 })
    expect(await flushQueue()).toEqual({ sent: 0, failed: 0 })
    vi.stubGlobal('confirm', vi.fn(() => true))
    mounted = mountWith(Outbox, target, { onClose: () => {} })
    await press('Send anyway')
    await vi.waitFor(() => expect(target.textContent).toContain('No unsent messages'))
    expect(confirm).toHaveBeenCalledWith('Send "Plan"? You cancelled it before.')
    expect(sends.map((s) => s.resend)).toEqual([undefined, true, undefined, true])
  })
})

describe('Unsent messages', () => {
  it('keeps a mail that may have been sent, says so, and sends it again only on request', async () => {
    await addQueuedMessage({ to: ['anna@example.test'], subject: 'Plan', body: 'b', createdAt: new Date().toISOString() })
    sendAnswers = [UNKNOWN]
    await flushQueue()
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    mounted = mountWith(Outbox, target, { onClose: () => {} })
    await vi.waitFor(() => expect(target.querySelector('[data-testid="outbox-unsure"]')?.textContent).toContain('may already have been sent'))
    await press('Retry now')
    await press('Send again')
    expect(sends).toHaveLength(1)
    confirm.mockReturnValue(true)
    await press('Send again')
    await vi.waitFor(() => expect(target.textContent).toContain('No unsent messages'))
    expect(sends.map((s) => s.resend)).toEqual([undefined, true])
  })
})

it('Edit of a queued message of an older version passes on that it may have been tried', async () => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('leoposta-queue', 2)
    req.onupgradeneeded = () => req.result.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  await new Promise<void>((resolve) => {
    const tx = db.transaction('outbox', 'readwrite')
    tx.objectStore('outbox').put({ id: 1, to: ['anna@example.test'], subject: 'Plan', body: 'b', createdAt: new Date().toISOString(), lastAttemptAt: new Date().toISOString() })
    tx.oncomplete = () => resolve()
  })
  db.close()
  mounted = mountWith(Outbox, target, { onClose: () => {} })
  await press('Edit')
  await vi.waitFor(() => expect(getState().composeDraft?.attemptedAt).toBe('1970-01-01T00:00:00.000Z'))
  await holdQueuedMessage(1, false)
})

describe('Scheduled mail', () => {
  const shown = { id: 'one', to: 'anna@example.test', cc: null, subject: 'Plan', scheduled: '2026-12-24T09:00:00Z', status: 'pending', sentAt: null, attempts: 0, lastError: null, nextAttemptAt: null, rejected: [], attachmentCount: 0 }
  it('Edit uses the status the server has now: a mail that became unknown is not taken back, and Send asks', async () => {
    scheduled = [shown]
    detail = { ...shown, status: 'unknown', text: 'Body', accountId: 'erika@example.test' }
    mounted = mountWith(ScheduledMail, target, { onClose: () => {} })
    await press('Edit')
    await vi.waitFor(() => expect(getState().isComposing).toBe(true))
    expect(getState().composeDraft).toMatchObject({ scheduledId: 'one', attemptedAt: '1970-01-01T00:00:00.000Z' })
    expect(getState().composeScheduled).toBeNull()
    expect([others.filter((o) => o.method === 'DELETE'), saves]).toEqual([[], []])
  })

  it('Edit of a mail that went out meanwhile says so and opens nothing', async () => {
    scheduled = [shown]
    detail = { ...shown, status: 'sent' }
    mounted = mountWith(ScheduledMail, target, { onClose: () => {} })
    await press('Edit')
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')?.textContent).toContain('already sent'))
    expect(getState().isComposing).toBe(false)
  })

  it('Cancel sending tells the server which status was shown', async () => {
    scheduled = [shown]
    vi.stubGlobal('confirm', vi.fn(() => true))
    mounted = mountWith(ScheduledMail, target, { onClose: () => {} })
    await press('Cancel sending')
    await vi.waitFor(() => expect(others.find((o) => o.method === 'DELETE')?.url).toContain('/scheduled/one?status=pending'))
  })

  it('a mail with an unknown outcome can be sent again after a question, edited or discarded', async () => {
    scheduled = [{ id: 'one', to: 'anna@example.test', cc: null, subject: 'Plan', scheduled: null, status: 'unknown', sentAt: null, attempts: 1, lastError: 'ETIMEDOUT: Timeout', nextAttemptAt: null, rejected: [], attachmentCount: 0 }]
    vi.stubGlobal('confirm', vi.fn(() => true))
    mounted = mountWith(ScheduledMail, target, { onClose: () => {} })
    await vi.waitFor(() => expect(target.textContent).toContain('May already have been sent: ETIMEDOUT: Timeout'))
    expect(button('Edit')).toBeTruthy()
    expect(button('Discard')).toBeTruthy()
    await press('Send again')
    await vi.waitFor(() => expect(others.find((o) => o.method === 'POST')).toMatchObject({ url: expect.stringContaining('/scheduled/one/send-now'), body: '{"resend":true}' }))
  })
})
