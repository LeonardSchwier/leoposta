// @vitest-environment jsdom
// Delete / Archive walk the list (the next message opens). An accidental
// repeat must not walk on: the second click of a mouse double click on the
// toolbar button, and the auto-repeat of a held key, are ignored. Deliberate
// separate clicks and presses still act each time.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import MessageView from '../components/MessageView.svelte'
import { setMessages, selectMessage, setActiveFolder, type MailMessage } from '../store'
import { isKeyRepeat } from '../lib/shortcuts'

function message(id: string): MailMessage {
  return { id, from: 'Max', fromAddress: 'max@example.test', to: ['erika@example.test'], subject: `S${id}`, body: 'b', date: '2026-11-01T09:00:00Z', flags: ['\\Seen'], folder: 'INBOX', headers: {}, bodyLoaded: true, attachments: [] } as MailMessage
}

let target: HTMLDivElement
beforeEach(() => {
  target = document.createElement('div')
  document.body.appendChild(target)
  setActiveFolder('INBOX')
  setMessages([message('1'), message('2')])
  selectMessage('1')
})
afterEach(() => target.remove())

const click = (label: string, detail: number) =>
  (target.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))

describe('toolbar Delete / Archive / Junk', () => {
  for (const label of ['Delete', 'Archive', 'Mark as junk']) {
    it(`${label}: the second click of a double click is ignored, a new single click acts`, () => {
      const calls: string[] = []
      const c = mount(MessageView, { target, props: { onAction: (id: string, a: unknown) => { calls.push(`${id}:${String(a)}`) } } })
      flushSync()
      click(label, 1)
      click(label, 2)
      expect(calls).toHaveLength(1)
      click(label, 1)
      expect(calls).toHaveLength(2)
      unmount(c)
    })
  }
})

describe('isKeyRepeat', () => {
  it('is true only for the auto-repeat of a held key', () => {
    expect(isKeyRepeat(new KeyboardEvent('keydown', { key: 'd', repeat: true }))).toBe(true)
    expect(isKeyRepeat(new KeyboardEvent('keydown', { key: 'd' }))).toBe(false)
  })
})
