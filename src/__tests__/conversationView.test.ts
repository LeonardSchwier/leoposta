import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import { get } from 'svelte/store'
import MessageView from '../components/MessageView.svelte'
import { setMessages, selectMessage, setActiveFolder, store } from '../store'
import { preferences } from '../lib/preferences'

let target: HTMLDivElement
let view: ReturnType<typeof mount> | null = null
let asked: string[] = []
let threadStatus = 200

const entry = (id: string, folder: string, current: boolean, from: string) => ({
  id, folder, current, from, fromAddress: `${from.toLowerCase()}@example.test`, to: ['max@example.test'], subject: 'Plan', body: '',
  date: `2026-01-0${id}T09:00:00Z`, flags: ['\\Seen'], attachments: [], headers: {}
})

beforeEach(() => {
  asked = []
  threadStatus = 200
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url)
    if (url.includes('/thread')) {
      const body = threadStatus === 200
        ? { messages: [entry('1', 'INBOX', false, 'Erika'), entry('2', 'INBOX', true, 'Max'), entry('3', 'Sent', false, 'Moritz')], truncated: false, failed: [] }
        : { error: 'The conversation needs the mail server, which cannot be reached.' }
      return new Response(JSON.stringify(body), { status: threadStatus })
    }
    return new Response(JSON.stringify({ ...entry('1', 'INBOX', false, 'Erika'), bodyHtml: '<p>older <script>window.bad=1</script>words</p>' }), { status: 200 })
  }))
  target = document.createElement('div')
  document.body.appendChild(target)
  setActiveFolder('INBOX')
})
afterEach(() => {
  if (view) unmount(view)
  view = null
  target.remove()
  preferences.update((p) => ({ ...p, conversationView: false }))
  vi.unstubAllGlobals()
})

function show(on: boolean) {
  preferences.update((p) => ({ ...p, conversationView: on }))
  setMessages([{ ...entry('2', 'INBOX', true, 'Max'), body: 'Opened text', bodyLoaded: true }])
  selectMessage('2')
  view = mount(MessageView, { target })
  flushSync()
}
const items = () => [...target.querySelectorAll<HTMLElement>('[data-testid="conversation-item"]')]

describe('conversation view', () => {
  it('asks nothing while the preference is off', () => {
    show(false)
    expect(asked.filter((u) => u.includes('/thread'))).toEqual([])
    expect(items()).toEqual([])
    expect(target.textContent).toContain('Opened text')
  })

  it('shows older and later messages collapsed around the opened one and expands one sanitised', async () => {
    show(true)
    await vi.waitFor(() => expect(items()).toHaveLength(2))
    const text = target.querySelector('.message-content')!.textContent!
    expect(text.indexOf('Erika')).toBeLessThan(text.indexOf('Opened text'))
    expect(text.indexOf('Opened text')).toBeLessThan(text.indexOf('Moritz'))
    expect(target.querySelector('[data-testid="thread-html"]')).toBeNull()
    items()[0].querySelector('button')!.click()
    await vi.waitFor(() => expect(target.querySelector('[data-testid="thread-html"]')?.textContent).toContain('words'))
    expect(target.querySelector('[data-testid="thread-html"] script')).toBeNull()
    items()[0].querySelector<HTMLButtonElement>('[aria-label="Actions for this message"] button')!.click()
    await vi.waitFor(() => expect(get(store).composeOriginalMessage?.id).toBe('1'))
  })

  it('says why the conversation is missing and keeps the opened message', async () => {
    threadStatus = 503
    show(true)
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')?.textContent).toContain('needs the mail server'))
    expect(target.textContent).toContain('Opened text')
  })
})
