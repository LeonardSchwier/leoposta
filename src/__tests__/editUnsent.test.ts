// @vitest-environment jsdom
// Reopening unsent mail in Compose (review 2026-11-21 "still open"):
// - a refused outbox message (Outbox → Edit) and a failed scheduled mail
//   (Scheduled → Edit) open in Compose with recipients, text and attachments;
// - the original is removed only once Compose sent, queued or saved it as a
//   draft; closing Compose keeps it (nothing is lost);
// - a send whose recipients the server partly refused says so (onSent).
// And the Scheduled panel lists pending, failed and sent mail.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'

const queue = vi.hoisted(() => ({ discarded: [] as number[], items: [] as unknown[], holds: [] as [number, boolean][] }))
vi.mock('../lib/offlineQueue', async (orig) => ({
  ...(await orig<typeof import('../lib/offlineQueue')>()),
  discardQueuedMessage: async (id: number) => { queue.discarded.push(id) },
  holdQueuedMessage: async (id: number, held: boolean) => { queue.holds.push([id, held]) },
  getQueuedMessages: async () => queue.items
}))

import Compose from '../components/Compose.svelte'
import Outbox from '../components/Outbox.svelte'
import ScheduledMail from '../components/ScheduledMail.svelte'
import { clearCompose, getState } from '../store'
import { openInCompose } from '../lib/reopenInCompose'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ATT = { filename: 'plan.txt', content: btoa('Plan'), contentType: 'text/plain' }

interface Call { url: string, method: string, body: unknown }
let calls: Call[] = []
let sendAnswer: Record<string, unknown> = { success: true, messageId: '<x@example.test>' }
let scheduled: Record<string, unknown>[] = []

beforeEach(() => {
  clearCompose()
  calls = []
  queue.discarded = []
  queue.items = []
  queue.holds = []
  sendAnswer = { success: true, messageId: '<x@example.test>' }
  scheduled = []
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const method = init.method || 'GET'
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const ok = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (url.includes('/api/send')) return ok(sendAnswer)
    if (url.includes('/api/drafts')) return ok({ success: true, folder: 'Drafts', uid: 7 })
    if (url.includes('/api/account')) return ok({ connected: true, signature: { enabled: false, text: '' } })
    if (/\/api\/scheduled\/[^/?]+$/.test(url)) {
      const id = decodeURIComponent(url.split('/').pop()!)
      const m = scheduled.find((x) => x.id === id)
      if (method === 'DELETE') { scheduled = scheduled.filter((x) => x !== m); return m ? ok({ success: true }) : ok({ error: 'Message not found' }, 404) }
      return m ? ok(m) : ok({ error: 'Message not found' }, 404)
    }
    if (url.includes('/api/scheduled')) return ok({ messages: scheduled })
    return ok({}, 404)
  }) as typeof fetch
})
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })

function mountIt(component: any, props: Record<string, unknown>) {
  const target = document.createElement('div')
  document.body.appendChild(target)
  return { c: mount(component, { target, props }), target }
}
const button = (root: ParentNode, text: string) =>
  Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement

describe('openInCompose', () => {
  it('fills Compose with the message and remembers where it came from', () => {
    openInCompose({ to: ['anna@example.test'], cc: ['cc@example.test'], bcc: [], subject: 'Plan', body: 'Text', attachments: [ATT] }, { outboxId: 3 })
    const s = getState()
    expect([s.isComposing, s.composeTo, s.composeCc, s.composeSubject, s.composeBody]).toEqual([true, ['anna@example.test'], ['cc@example.test'], 'Plan', 'Text'])
    expect(s.composeDraft).toEqual({ attachments: [ATT], outboxId: 3 })
  })
})

describe('Compose with a reopened unsent message', () => {
  it('sent: the outbox record is removed; the attachments go along', async () => {
    openInCompose({ to: ['anna@example.test'], subject: 'Plan', body: 'Text', attachments: [ATT] }, { outboxId: 3 })
    const { c, target } = mountIt(Compose, { onClose: () => {} })
    await sleep(60)
    button(target, 'Send').click()
    await sleep(60)
    const send = calls.find((x) => x.url.includes('/api/send'))!
    expect((send.body as { attachments: unknown[] }).attachments).toEqual([ATT])
    expect(queue.discarded).toEqual([3])
    unmount(c)
    await sleep(10)
    expect(queue.holds, 'sent and removed: nothing to release').toEqual([])
  })

  it('an outbox message goes out from the account it was written under', async () => {
    openInCompose({ to: ['anna@example.test'], subject: 'Plan', body: 'Text' }, { outboxId: 3, account: 'max@example.test' })
    const headers: (string | null)[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).includes('/api/send')) headers.push(new Headers(init.headers).get('x-account'))
      return realFetch(input, init)
    }) as typeof fetch
    const { c, target } = mountIt(Compose, { onClose: () => {} })
    await sleep(60)
    button(target, 'Send').click()
    await sleep(60)
    expect(headers).toEqual(['max@example.test'])
    unmount(c)
  })

  it('a reopened message is ready at once (nothing to seed): data-seeded is set', async () => {
    openInCompose({ to: ['anna@example.test'], subject: 'Plan', body: 'Text' }, { outboxId: 3 })
    const { c, target } = mountIt(Compose, { onClose: () => {} })
    await sleep(20)
    flushSync()
    expect(target.querySelector('#compose-body')?.getAttribute('data-seeded')).toBe('true')
    expect((target.querySelector('#compose-body') as HTMLTextAreaElement).value).toBe('Text')
    unmount(c)
  })

  it('closed without sending: the outbox record stays', async () => {
    openInCompose({ to: ['anna@example.test'], subject: 'Plan', body: 'Text' }, { outboxId: 3 })
    const onClose = vi.fn()
    const { c, target } = mountIt(Compose, { onClose })
    await sleep(60)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    ;(target.querySelector('.close-btn') as HTMLButtonElement).click()
    await sleep(30)
    unmount(c)
    await sleep(10)
    expect(queue.discarded).toEqual([])
    expect(queue.holds, 'released: the outbox sends it again').toEqual([[3, false]])
  })

  it('a failed scheduled mail: after sending, the scheduled entry is deleted; saving as draft does too', async () => {
    scheduled = [{ id: 'abc', status: 'failed' }, { id: 'def', status: 'failed' }]
    openInCompose({ to: ['anna@example.test'], subject: 'S', body: 'B' }, { scheduledId: 'abc' })
    let m = mountIt(Compose, { onClose: () => {} })
    await sleep(60)
    button(m.target, 'Send').click()
    await sleep(60)
    expect(calls.some((x) => x.method === 'DELETE' && x.url.endsWith('/api/scheduled/abc'))).toBe(true)
    unmount(m.c)

    openInCompose({ to: ['anna@example.test'], subject: 'S', body: 'B' }, { scheduledId: 'def' })
    m = mountIt(Compose, { onClose: () => {}, onDraftSaved: () => {} })
    await sleep(60)
    button(m.target, 'Save Draft').click()
    await sleep(60)
    const draft = calls.find((x) => x.url.includes('/api/drafts'))!
    expect('replaceUid' in (draft.body as object)).toBe(false)
    expect(calls.some((x) => x.method === 'DELETE' && x.url.endsWith('/api/scheduled/def'))).toBe(true)
    unmount(m.c)
  })

  it('recipients the server refused are passed to onSent', async () => {
    sendAnswer = { success: true, messageId: '<x@example.test>', rejected: ['nobody@example.test'] }
    openInCompose({ to: ['anna@example.test', 'nobody@example.test'], subject: 'S', body: 'B' }, {})
    const onSent = vi.fn()
    const { c, target } = mountIt(Compose, { onClose: () => {}, onSent })
    await sleep(60)
    button(target, 'Send').click()
    await sleep(60)
    expect(onSent).toHaveBeenCalledWith({ rejected: ['nobody@example.test'] })
    unmount(c)
  })
})

describe('Outbox → Edit', () => {
  it('opens the refused message in Compose and closes the panel; the record is not discarded yet', async () => {
    queue.items = [{ id: 9, to: ['anna@example.test'], cc: [], bcc: ['b@example.test'], subject: 'Refused', body: 'Body', attachments: [ATT], account: 'erika@example.test', createdAt: '2026-12-01T10:00:00Z', lastError: '550 no such user' }]
    const onClose = vi.fn()
    const { c, target } = mountIt(Outbox, { online: true, onClose })
    await sleep(30)
    flushSync()
    target.querySelector<HTMLButtonElement>('button[aria-label="Edit \\"Refused\\""]')!.click()
    await sleep(20)
    expect(onClose).toHaveBeenCalled()
    const s = getState()
    expect([s.isComposing, s.composeSubject, s.composeBcc]).toEqual([true, 'Refused', ['b@example.test']])
    expect(s.composeDraft).toEqual({ attachments: [ATT], outboxId: 9, account: 'erika@example.test' })
    expect(queue.holds, 'held: an "online" flush must not send the old version meanwhile').toEqual([[9, true]])
    expect(queue.discarded).toEqual([])
    unmount(c)
  })
})

describe('Scheduled panel', () => {
  const base = { to: 'anna@example.test', cc: null, bcc: null, accountId: 'erika@example.test', attempts: 0, lastError: null, nextAttemptAt: null, rejected: [], attachmentCount: 0, sentAt: null }
  it('lists pending, failed and sent mail; Cancel deletes a pending one', async () => {
    scheduled = [
      { ...base, id: 'p', subject: 'Later', status: 'pending', scheduled: '2026-12-24T09:00:00Z' },
      { ...base, id: 'f', subject: 'Broken', status: 'failed', scheduled: '2026-12-01T09:00:00Z', attempts: 3, lastError: '550 mailbox unavailable' },
      { ...base, id: 's', subject: 'Gone out', status: 'sent', scheduled: '2026-11-30T09:00:00Z', sentAt: '2026-11-30T09:00:05Z', rejected: ['nobody@example.test'] }
    ]
    const { c, target } = mountIt(ScheduledMail, { onClose: () => {} })
    await sleep(30)
    flushSync()
    const items = target.querySelectorAll('[data-testid="scheduled-item"]')
    expect(Array.from(items).map((i) => i.getAttribute('data-status'))).toEqual(['pending', 'failed', 'sent'])
    expect(items[1].textContent).toContain('550 mailbox unavailable')
    expect(items[2].textContent).toContain('Not delivered to: nobody@example.test')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    items[0].querySelector<HTMLButtonElement>('button[aria-label="Cancel \\"Later\\""]')!.click()
    await sleep(30)
    flushSync()
    expect(calls.some((x) => x.method === 'DELETE' && x.url.endsWith('/api/scheduled/p'))).toBe(true)
    expect(target.querySelectorAll('[data-testid="scheduled-item"]')).toHaveLength(2)
    unmount(c)
  })

  it('Edit on a failed mail loads it whole and opens it in Compose', async () => {
    scheduled = [{ ...base, id: 'f', subject: 'Broken', status: 'failed', scheduled: '2026-12-01T09:00:00Z', to: 'anna@example.test, bob@example.test', cc: 'c@example.test', text: 'Body', attachments: [ATT], attachmentCount: 1 }]
    const onClose = vi.fn()
    const { c, target } = mountIt(ScheduledMail, { onClose })
    await sleep(30)
    flushSync()
    target.querySelector<HTMLButtonElement>('button[aria-label="Edit \\"Broken\\""]')!.click()
    await sleep(30)
    const s = getState()
    expect([s.isComposing, s.composeTo, s.composeCc, s.composeSubject, s.composeBody]).toEqual([true, ['anna@example.test', 'bob@example.test'], ['c@example.test'], 'Broken', 'Body'])
    expect(s.composeDraft).toEqual({ attachments: [ATT], scheduledId: 'f' })
    expect(onClose).toHaveBeenCalled()
    unmount(c)
  })

  it('an empty list says so; a failed load is shown', async () => {
    let m = mountIt(ScheduledMail, { onClose: () => {} })
    await sleep(30)
    flushSync()
    expect(m.target.textContent).toContain('No scheduled mail.')
    unmount(m.c)
    globalThis.fetch = (async () => new Response('{"error":"boom"}', { status: 500 })) as typeof fetch
    m = mountIt(ScheduledMail, { onClose: () => {} })
    await sleep(30)
    flushSync()
    expect(m.target.querySelector('[role="alert"]')?.textContent).toContain('boom')
    unmount(m.c)
  })
})
