import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import { get } from 'svelte/store'
import MessageView from '../components/MessageView.svelte'
import { setMessages, selectMessage, setActiveFolder, setActiveAccount, store, type Folder } from '../store'
import { preferences } from '../lib/preferences'

let target: HTMLDivElement
let view: ReturnType<typeof mount> | null = null
let asked: string[] = []
let threadStatus = 200
let unread: string[] = []
let release: () => void = () => {}
let held = false
let consumed: Promise<void>

const entry = (id: string, folder: string, current: boolean, from: string) => ({
  id, folder, current, from, fromAddress: `${from.toLowerCase()}@example.test`, to: ['max@example.test'], subject: 'Plan', body: '',
  date: `2026-01-0${id}T09:00:00Z`, flags: unread.includes(id) ? [] : ['\\Seen'], attachments: [], headers: {}
})

beforeEach(() => {
  asked = []
  threadStatus = 200
  unread = []
  held = false
  consumed = undefined as unknown as Promise<void>
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url)
    if (url.includes('/thread')) {
      const body = threadStatus === 200
        ? { messages: [entry('1', 'INBOX', false, 'Erika'), entry('2', 'INBOX', true, 'Max'), entry('3', 'Sent', false, 'Moritz')], truncated: false, failed: [] }
        : { error: 'The conversation needs the mail server, which cannot be reached.' }
      return new Response(JSON.stringify(body), { status: threadStatus })
    }
    if (held) await new Promise<void>((resolve) => { release = resolve })
    const answer = new Response(JSON.stringify({ ...entry('1', 'INBOX', false, 'Erika'), flags: ['\\Seen'], bodyHtml: '<p>older <script>window.bad=1</script>words</p>' }), { status: 200 })
    const read = answer.json.bind(answer)
    consumed = new Promise((done) => { answer.json = async () => { const body = await read(); done(); return body } })
    return answer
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
    await vi.waitFor(() => expect(target.querySelector('[data-testid="conversation-offline"]')?.textContent).toContain('needs the mail server'))
    expect(target.querySelector('[role="alert"]')).toBeNull()
    expect(target.textContent).toContain('Opened text')
  })

  it('reports another failure as an error', async () => {
    threadStatus = 500
    show(true)
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')?.textContent).toContain('could not be loaded'))
  })

  const unseen = (id: string) => get(store).folders.find((f) => f.id === id)?.unseen
  const rowFlags = () => get(store).messages.find((m) => m.id === '1')?.flags
  function withUnread(ids: string[]) {
    unread = ids
    store.update((s) => ({ ...s, folders: ['INBOX', 'Sent'].map((id) => ({ id, name: id, unseen: 2 }) as Folder) }))
    show(true)
    setMessages([...get(store).messages, { ...entry('1', 'INBOX', false, 'Erika') }])
    flushSync()
  }
  const open = (n: number) => items()[n].querySelector('button')!.click()

  it('marks the list row read, keeps its other flags and lowers the badge', async () => {
    withUnread(['1'])
    await vi.waitFor(() => expect(items()).toHaveLength(2))
    store.update((s) => ({ ...s, messages: s.messages.map((m) => (m.id === '1' ? { ...m, flags: ['\\Flagged'] } : m)) }))
    open(0)
    await vi.waitFor(() => expect(rowFlags()).toEqual(['\\Flagged', '\\Seen']))
    expect(unseen('INBOX')).toBe(1)
  })

  it('lowers the badge of another folder', async () => {
    withUnread(['3'])
    await vi.waitFor(() => expect(items()).toHaveLength(2))
    open(1)
    await vi.waitFor(() => expect(unseen('Sent')).toBe(1))
    expect(unseen('INBOX')).toBe(2)
  })

  it.each([
    ['message', () => selectMessage('1')],
    ['folder', () => store.update((s) => ({ ...s, activeFolder: 'Sent' }))],
    ['account', () => setActiveAccount('other')]
  ])('leaves the store alone when an answer arrives after switching the %s', async (_what, change) => {
    withUnread(['1'])
    await vi.waitFor(() => expect(items()).toHaveLength(2))
    held = true
    open(0)
    await vi.waitFor(() => expect(asked.some((u) => u.includes('/message/1?'))).toBe(true))
    change()
    flushSync()
    release()
    await vi.waitFor(() => expect(consumed).toBeDefined())
    await consumed
    for (let i = 0; i < 20; i++) await null
    expect(rowFlags()).toEqual([])
    expect(unseen('INBOX')).toBe(2)
    setActiveAccount(null)
  })

  it('keeps the opened message in place when earlier entries appear above it', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top: items().length * 40 }) as DOMRect)
    show(true)
    const scroller = target.querySelector('.message-content')!
    Object.defineProperty(scroller, 'scrollTop', { value: 0, writable: true })
    await vi.waitFor(() => expect(scroller.scrollTop).toBe(80))
    rect.mockRestore()
  })
})

it('expanding a unified inbox reply marks the account-qualified parent row read', async () => {
  unread = ['1']
  preferences.update(p => ({ ...p, conversationView: true }))
  setMessages([
    { ...entry('1', 'INBOX', false, 'Erika'), id: '1~one@example.test' },
    { ...entry('1', 'INBOX', false, 'Erika'), id: '1~two@example.test' },
    { ...entry('2', 'INBOX', true, 'Max'), id: '2~two@example.test', body: 'Answer', bodyLoaded: true }
  ])
  selectMessage('2~two@example.test')
  view = mount(MessageView, { target })
  await vi.waitFor(() => expect(items()).toHaveLength(2))
  items()[0].querySelector('button')!.click()
  await vi.waitFor(() => expect(target.querySelector('[data-testid="thread-html"]')).not.toBeNull())
  expect(get(store).messages.slice(0, 2).map(m => m.flags)).toEqual([[], ['\\Seen']])
})
