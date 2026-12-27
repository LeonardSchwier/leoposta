import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'

import ScheduledMail from '../components/ScheduledMail.svelte'
import { clearCompose, getState, setComposing } from '../store'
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
  setComposing(false)
  calls = []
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

describe('Scheduled panel: Edit on a waiting mail', () => {
  const base = { to: 'anna@example.test', cc: null, bcc: null, accountId: 'erika@example.test', attempts: 0, lastError: null, nextAttemptAt: null, rejected: [], attachmentCount: 0, sentAt: null }
  it('takes the mail back and opens it in Compose', async () => {
    scheduled = [{ ...base, id: 'p', subject: 'Later', status: 'pending', scheduled: '2026-12-24T09:00:00Z', text: 'Body', attachments: [ATT], attachmentCount: 1 }]
    const onClose = vi.fn()
    const { c, target } = mountIt(ScheduledMail, { onClose })
    await sleep(30)
    flushSync()
    target.querySelector<HTMLButtonElement>('button[aria-label="Edit \\"Later\\""]')!.click()
    await sleep(30)
    const s = getState()
    expect([s.isComposing, s.composeTo, s.composeSubject, s.composeBody]).toEqual([true, ['anna@example.test'], 'Later', 'Body'])
    expect(s.composeDraft).toEqual({ attachments: [ATT], account: 'erika@example.test', uid: '7', takenBack: true })
    expect(calls.find((x) => x.method === 'POST' && x.url.endsWith('/api/drafts'))?.body).toMatchObject({ subject: 'Later', body: 'Body', to: ['anna@example.test'], attachments: [ATT] })
    expect(calls.some((x) => x.method === 'DELETE' && x.url.endsWith('/api/scheduled/p?status=pending'))).toBe(true)
    expect(scheduled).toEqual([])
    expect(onClose).toHaveBeenCalled()
    unmount(c)
  })

  it('a mail that is already being sent is not opened and says so', async () => {
    scheduled = [{ ...base, id: 'p', subject: 'Later', status: 'pending', scheduled: '2026-12-24T09:00:00Z', text: 'Body' }]
    const real = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) =>
      init.method === 'DELETE'
        ? new Response('{"error":"The message is already being sent","code":"already_sending"}', { status: 409 })
        : real(input, init)) as typeof fetch
    const onClose = vi.fn()
    const { c, target } = mountIt(ScheduledMail, { onClose })
    await sleep(30)
    flushSync()
    target.querySelector<HTMLButtonElement>('button[aria-label="Edit \\"Later\\""]')!.click()
    await sleep(30)
    flushSync()
    expect(target.querySelector('[role="alert"]')?.textContent).toContain('already being sent')
    expect(getState().isComposing).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    unmount(c)
  })
})
