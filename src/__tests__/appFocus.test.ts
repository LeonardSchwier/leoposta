import { describe, it, expect, afterEach } from 'vitest'
import { mount, unmount, flushSync, tick } from 'svelte'
import CommandPalette from '../components/CommandPalette.svelte'
import MessageView from '../components/MessageView.svelte'
import { preferences } from '../lib/preferences'
import { fakeBackend, startApp, mail, type Backend } from './appHarness'
import { getState, setActiveFolder, setMessages, selectMessage } from '../store'

let app: Awaited<ReturnType<typeof startApp>> | undefined
let backend: Backend
afterEach(() => { app?.stop(); app = undefined })

describe('keyboard focus in the list', () => {
  it('Enter and Space on a row’s star button are left to the button', async () => {
    backend = fakeBackend()
    app = await startApp()
    const star = app.row('2').querySelector<HTMLButtonElement>('.star-btn')!
    for (const key of ['Enter', ' ']) {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      star.dispatchEvent(e)
      expect(e.defaultPrevented).toBe(false)
    }
    expect(getState().selectedMessageId).toBeNull()
  })

  it('the focus follows j and k, so Enter does not jump back', async () => {
    backend = fakeBackend()
    app = await startApp()
    await app.click(app.row('1'))
    app.row('1').focus()
    await app.press('j')
    expect(document.activeElement).toBe(app.row('2'))
    await app.press('Enter')
    expect(getState().selectedMessageId).toBe('2')
  })
})

describe('command palette', () => {
  it('keeps the highlighted command in view', async () => {
    const seen: string[] = []
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { seen.push(this.textContent!.trim()) }
    const target = document.createElement('div')
    document.body.appendChild(target)
    const commands = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, label: `Command ${i}`, run: () => {} }))
    const c = mount(CommandPalette, { target, props: { commands, onClose: () => {} } })
    flushSync()
    target.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await tick()
    await tick()
    expect(seen).toEqual(['Command 1'])
    unmount(c)
    target.remove()
    HTMLElement.prototype.scrollIntoView = original
  })
})

describe('middle click on a link in a mail', () => {
  const click = (el: Element, type: string, button: number) => {
    const e = new MouseEvent(type, { button, bubbles: true, cancelable: true })
    el.dispatchEvent(e)
    flushSync()
    return e
  }

  it('goes through link protection like a click; a right click is left to the menu', () => {
    setActiveFolder('INBOX')
    setMessages([mail('1', { bodyHtml: '<p><a href="https://shop.example.test/p">Shop</a></p>', bodyLoaded: true, attachments: [] })])
    selectMessage('1')
    preferences.update((p) => ({ ...p, linkProtection: true }))
    const target = document.createElement('div')
    document.body.appendChild(target)
    const c = mount(MessageView, { target })
    flushSync()
    const link = target.querySelector('.message-content a')!
    expect(click(link, 'auxclick', 2).defaultPrevented).toBe(false)
    expect(target.querySelector('[aria-label="Open Link"]')).toBeNull()
    expect(click(link, 'auxclick', 1).defaultPrevented).toBe(true)
    expect(target.querySelector('[aria-label="Open Link"]')).not.toBeNull()
    unmount(c)
    target.remove()
    setMessages([])
    selectMessage(null)
  })
})
