import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'

const queue = vi.hoisted(() => ({ discarded: [] as number[], items: [] as unknown[], holds: [] as [number, boolean][] }))
vi.mock('../lib/offlineQueue', async (orig) => ({
  ...(await orig<typeof import('../lib/offlineQueue')>()),
  addQueuedMessage: async (item: unknown) => { queue.items.push(structuredClone(item)) },
  discardQueuedMessage: async (id: number) => { queue.discarded.push(id) },
  holdQueuedMessage: async (id: number, held: boolean) => { queue.holds.push([id, held]) },
  getQueuedMessages: async () => queue.items,
  getQueuedMessage: async (id: number) => (queue.items as { id?: number }[]).find((m) => m.id === id)
}))

import Compose from '../components/Compose.svelte'
import Outbox from '../components/Outbox.svelte'
import ScheduledMail from '../components/ScheduledMail.svelte'
import { clearCompose, getState } from '../store'
import { openInCompose, recipientList, takeBack } from '../lib/reopenInCompose'
import { mountWith } from './helpers'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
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
    if (/\/api\/scheduled\/[^/]+$/.test(url)) {
      const id = decodeURIComponent(url.split('/').pop()!.split('?')[0])
      const m = scheduled.find((x) => x.id === id)
      if (method === 'DELETE') { scheduled = scheduled.filter((x) => x !== m); return m ? ok({ success: true }) : ok({ error: 'Message not found' }, 404) }
      return m ? ok(m) : ok({ error: 'Message not found' }, 404)
    }
    if (url.includes('/api/scheduled')) return ok({ messages: scheduled })
    return ok({}, 404)
  }) as typeof fetch
})
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })

function mountIt(component: unknown, props: Record<string, unknown>) {
  const target = document.createElement('div')
  document.body.appendChild(target)
  return { c: mountWith(component, target, props), target }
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
  it('carries a queued take-back into a second edit', async () => {
    queue.items = [{ id: 8, to: ['anna@example.test'], subject: 'Restored', body: 'Text', draftSaveId: 'original-save', createdAt: '2026-12-01T10:00:00Z' }]
    const { c, target } = mountIt(Outbox, { online: true, onClose: () => {} })
    await vi.waitFor(() => expect(target.querySelector('.outbox-edit')).toBeTruthy())
    target.querySelector<HTMLButtonElement>('.outbox-edit')!.click()
    await vi.waitFor(() => expect(getState().composeDraft).toMatchObject({ outboxId: 8, draftSaveId: 'original-save' }))
    unmount(c)
  })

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
    expect(s.composeDraft).toEqual({ attachments: [ATT], outboxId: 9, account: 'erika@example.test', attemptedAt: '1970-01-01T00:00:00.000Z' })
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
    expect(calls.some((x) => x.method === 'DELETE' && x.url.endsWith('/api/scheduled/p?status=pending'))).toBe(true)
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
    expect(s.composeDraft).toEqual({ attachments: [ATT], scheduledId: 'f', account: 'erika@example.test' })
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

it('keeps a comma inside a quoted display name when reopening a scheduled message', () => {
  expect(recipientList('"Muster, Erika" <erika@example.test>, b@example.test'))
    .toEqual(['"Muster, Erika" <erika@example.test>', 'b@example.test'])
})

it('restores a formatted queued reply with threading intact', async () => {
  const thread = { inReplyTo: '<q@example.test>', references: '<root@example.test> <q@example.test>' }
  openInCompose({ to: ['b@example.test'], subject: 'Re: Plan', body: 'Yes', bodyHtml: '<strong>Yes</strong>', ...thread }, { outboxId: 3 })
  const { c, target } = mountIt(Compose, { onClose: () => {} })
  await sleep(30)
  expect(target.querySelector('#compose-body strong')?.textContent).toBe('Yes')
  button(target, 'Send').click()
  await sleep(30)
  expect(calls.find(x => x.url.endsWith('/api/send'))?.body).toMatchObject({ body: 'Yes', bodyHtml: '<strong>Yes</strong>', ...thread })
  await unmount(c)
})

it('asks before losing the only copy after Undo Send', async () => {
  openInCompose({ to: ['b@example.test'], subject: 'Undone', body: 'Keep me' }, {})
  const onClose = vi.fn()
  const { c, target } = mountIt(Compose, { onClose })
  await sleep(30)
  target.querySelector<HTMLButtonElement>('.close-btn')!.click()
  flushSync()
  expect(onClose).not.toHaveBeenCalled()
  expect(target.querySelector('[role=alertdialog]')).toBeTruthy()
  await unmount(c)
})

it('stores attachments with the rich body in the offline queue', async () => {
  const message = { to: ['b@example.test'], subject: 'Offline', body: 'A', bodyHtml: '<b>A</b>', attachments: [ATT] }
  openInCompose(message, {})
  const network = globalThis.fetch
  globalThis.fetch = (input, init) => String(input).includes('/api/send')
    ? Promise.reject(new TypeError('offline')) : network(input, init)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const { c, target } = mountIt(Compose, { onClose: () => {} })
  await sleep(30)
  button(target, 'Send').click()
  await sleep(30)
  expect(queue.items[0]).toMatchObject(message)
  await unmount(c)
})

it('saves an edited outbox item as a draft in its original account', async () => {
  const account = 'original@example.test'
  openInCompose({ to: ['b@example.test'], subject: 'Plan', body: 'A' }, { outboxId: 3, account })
  const network = globalThis.fetch
  const headers: (string | null)[] = []
  globalThis.fetch = (input, init) => {
    if (String(input).endsWith('/api/drafts')) headers.push(new Headers(init?.headers).get('x-account'))
    return network(input, init)
  }
  const { c, target } = mountIt(Compose, { onClose: () => {} })
  await sleep(30)
  button(target, 'Save Draft').click()
  await sleep(30)
  expect(headers).toEqual([account])
  await unmount(c)
})

describe('Edit keeps the scheduled time', () => {
  const base = { to: 'anna@example.test', cc: null, bcc: null, accountId: 'erika@example.test', attempts: 0, lastError: null, nextAttemptAt: null, rejected: [], attachmentCount: 0, sentAt: null, text: 'Body' }
  async function editScheduled(msg: Record<string, unknown>) {
    scheduled = [{ ...base, ...msg }]
    const { c, target } = mountIt(ScheduledMail, { onClose: () => {} })
    await sleep(30)
    flushSync()
    target.querySelector<HTMLButtonElement>(`button[aria-label="Edit \\"${msg.subject}\\""]`)!.click()
    await sleep(30)
    await unmount(c)
  }

  it('a waiting mail stays scheduled: Compose shows the time and Send sends it along', async () => {
    const at = '2027-03-01T09:00:00.000Z'
    await editScheduled({ id: 'p', subject: 'Later', status: 'pending', scheduled: at })
    expect(getState().composeScheduled).toBe(at)
    const { c, target } = mountIt(Compose, { onClose: () => {} })
    await sleep(30)
    flushSync()
    expect(target.textContent).toContain('Scheduled:')
    button(target, 'Send').click()
    await sleep(30)
    expect(calls.find((x) => x.url.endsWith('/api/send'))?.body).toMatchObject({ scheduled: at })
    await unmount(c)
  })

  it('a time that has passed while the mail was waiting stays visible', async () => {
    await editScheduled({ id: 'p', subject: 'Overdue', status: 'pending', scheduled: '2026-01-01T09:00:00.000Z' })
    expect(getState().composeScheduled).toBe('2026-01-01T09:00:00.000Z')
  })

  it('a mail held for Undo Send has no scheduled time to restore', async () => {
    await editScheduled({ id: 'u', subject: 'Held', status: 'pending', undo: true, scheduled: '2027-03-01T09:00:00.000Z' })
    expect(getState().composeScheduled).toBeNull()
  })

  it('a queued scheduled mail from the outbox keeps its time', async () => {
    const at = '2027-03-01T09:00:00.000Z'
    queue.items = [{ id: 4, to: ['anna@example.test'], subject: 'Queued later', body: 'B', scheduled: at, createdAt: '2026-12-01T10:00:00Z' }]
    const { c, target } = mountIt(Outbox, { online: false, onClose: () => {} })
    await sleep(30)
    flushSync()
    target.querySelector<HTMLButtonElement>('button[aria-label="Edit \\"Queued later\\""]')!.click()
    await sleep(20)
    expect(getState().composeScheduled).toBe(at)
    await unmount(c)
  })
})

describe('taking a message back', () => {
  it.each(['Send', 'Save Draft', 'Discard'])('settles an offline take-back on %s', async (action) => {
    scheduled = [{ id: 's3', to: ['anna@example.test'], subject: 'Team', text: 'Notes' }]
    const inner = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const result = await inner(input, init)
      return String(input).endsWith('/api/drafts') && init.method === 'POST'
        ? new Response(JSON.stringify({ success: true, queued: true, folder: 'Drafts' })) : result
    }) as typeof fetch
    await takeBack('s3', { ...(scheduled[0] as object), accountId: 'erika@example.test' } as never)
    const { c, target } = mountIt(Compose, { onClose: () => {} })
    await sleep(60)
    if (action === 'Discard') {
      target.querySelector<HTMLButtonElement>('[aria-label="Close compose (Esc)"]')!.click()
      flushSync()
    }
    button(target, action).click()
    await sleep(60)
    const requests = calls.filter(x => x.url.includes('/api/drafts'))
    const { saveId } = requests[0].body as { saveId: string }
    expect(saveId).toBeTruthy()
    if (action === 'Save Draft') expect(requests[1].body).toMatchObject({ replaceSaves: [saveId] })
    else expect(requests[1]).toMatchObject({ method: 'DELETE', url: '/api/drafts/by-save/' + saveId })
    unmount(c)
  })

  it('says that a copy still appears in Drafts when the mail server cannot be reached', async () => {
    scheduled = [{ id: 's1', to: ['anna@example.test'], subject: 'Plan', text: 'Text' }]
    const inner = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) =>
      String(input).includes('/api/drafts') ? new Response(JSON.stringify({ success: true, queued: true, folder: 'Drafts' })) : inner(input, init)) as typeof fetch
    const notice = await takeBack('s1', { ...(scheduled[0] as object), accountId: 'erika@example.test' } as never)
    expect(notice).toContain('will appear in Drafts later')
    expect(getState().composeDraft?.uid).toBeUndefined()
  })

  it('cancels and saves for the account the message belongs to, not the active one', async () => {
    scheduled = [{ id: 's2', to: ['anna@example.test'], subject: 'Plan', text: 'Text' }]
    const inner = globalThis.fetch
    const sent: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      sent.push(`${init.method || 'GET'} ${String(input)} ${JSON.stringify(init.headers)}`)
      return inner(input, init)
    }) as typeof fetch
    await takeBack('s2', { ...(scheduled[0] as object), accountId: 'second@example.test' } as never)
    expect(sent.find((line) => line.startsWith('DELETE'))).toContain('second')
  })
})
