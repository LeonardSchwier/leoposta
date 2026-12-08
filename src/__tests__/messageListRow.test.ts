import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import MessageList from '../components/MessageList.svelte'
import { setMessages, selectMessage, type MailMessage } from '../store'
import type { MessageAction } from '../lib/messageActions'

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })

const PICTOGRAPH = /\p{Extended_Pictographic}/u
const message = (id: string, flags: string[], extra: Partial<MailMessage> = {}) => ({
  id, from: `Erika ${id}`, to: [], subject: `Subject ${id}`, body: 'Preview text', date: new Date().toISOString(),
  flags, folder: 'INBOX', headers: {}, ...extra
}) as unknown as MailMessage

let target: HTMLDivElement
let c: ReturnType<typeof mount>
let actions: [string, MessageAction][]

beforeEach(() => {
  actions = []
  target = document.createElement('div')
  document.body.appendChild(target)
  setMessages([
    message('unread', []),
    message('read', ['\\Seen']),
    message('starred', ['\\Seen', '\\Flagged'], { attachments: [{ filename: 'plan.pdf' }] } as Partial<MailMessage>),
  ])
  selectMessage(null)
  c = mount(MessageList, { target, props: { onAction: (id: string, a: MessageAction) => { actions.push([id, a]) } } })
  flushSync()
})
afterEach(() => {
  unmount(c)
  target.remove()
  setMessages([])
})

const row = (id: string) => [...target.querySelectorAll<HTMLElement>('.message-row')].find((r) => r.textContent!.includes(`Subject ${id}`))!

describe('message list row in the GNOME style (docs/design/native-ui.md §4.3)', () => {
  it('an unread message has an unread dot in the leading column; a read one has none', () => {
    const dot = row('unread').querySelector('.unread-dot')
    expect(dot).not.toBeNull()
    expect(dot!.closest('.row-lead')).not.toBeNull()
    expect(row('read').querySelector('.unread-dot')).toBeNull()
  })

  it('star, attachment and date sit on the sender line', () => {
    const top = row('starred').querySelector('.message-top')!
    expect([...top.children].map((e) => e.className.split(' ')[0])).toEqual(['sender-name', 'attachment-flag', 'star-btn', 'message-date'])
    expect(top.querySelector('.attachment-flag [data-icon="attachment"]')).not.toBeNull()
    expect(top.querySelector('.attachment-flag')!.getAttribute('aria-label')).toBe('Has attachments')
  })

  it('the star shows the starred and non-starred symbolic icons and toggles the flag', () => {
    const on = row('starred').querySelector<HTMLButtonElement>('.star-btn')!
    const off = row('read').querySelector<HTMLButtonElement>('.star-btn')!
    expect(on.querySelector('[data-icon="starred"]')).not.toBeNull()
    expect(on.getAttribute('aria-pressed')).toBe('true')
    expect(off.querySelector('[data-icon="unstarred"]')).not.toBeNull()
    expect(off.getAttribute('aria-pressed')).toBe('false')
    on.click()
    off.click()
    expect(actions).toEqual([['starred', 'unstar'], ['read', 'star']])
  })

  it('rows and the empty state contain no emoji', () => {
    expect(target.querySelector('.message-list')!.textContent).not.toMatch(PICTOGRAPH)
    setMessages([])
    flushSync()
    expect(target.querySelector('.empty-state [data-icon]')).not.toBeNull()
    expect(target.textContent).not.toMatch(PICTOGRAPH)
  })

  it('an attachment-only message previews its attachment count without an emoji', () => {
    setMessages([message('att', ['\\Seen'], { body: '', attachments: [{ filename: 'a.pdf' }, { filename: 'b.pdf' }] } as Partial<MailMessage>)])
    flushSync()
    expect(row('att').querySelector('.message-preview')!.textContent).toBe('2 attachments')
  })
})
