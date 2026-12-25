import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import ContextMenu from '../components/ContextMenu.svelte'

let target: HTMLDivElement
let opener: HTMLButtonElement
let appKeys: string[]
const onAppKey = (e: KeyboardEvent) => appKeys.push(e.key)
beforeEach(() => {
  opener = document.createElement('button')
  opener.textContent = 'row'
  document.body.appendChild(opener)
  opener.focus()
  target = document.createElement('div')
  document.body.appendChild(target)
  appKeys = []
  window.addEventListener('keydown', onAppKey)
})
afterEach(() => { window.removeEventListener('keydown', onAppKey); document.body.innerHTML = '' })

const press = (key: string, extra: KeyboardEventInit = {}) => {
  ;(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
  flushSync()
}
const focused = () => document.activeElement?.textContent?.trim()

function open(actions: Record<string, () => void> = {}, onClose = vi.fn()) {
  const items = [
    { label: 'Reply', action: actions.Reply },
    { label: 'Archive', action: actions.Archive },
    { divider: true, label: '' },
    { label: 'Delete', danger: true, action: actions.Delete }
  ]
  const c = mount(ContextMenu, { target, props: { x: 10, y: 10, items, onClose } })
  flushSync()
  return { c, onClose }
}

describe('ContextMenu keyboard', () => {
  it('is a menu of menuitems with the first item focused', () => {
    const { c } = open()
    expect(target.querySelector('[role="menu"]')).not.toBeNull()
    expect(Array.from(target.querySelectorAll('[role="menuitem"]')).map((b) => b.textContent?.trim())).toEqual(['Reply', 'Archive', 'Delete'])
    expect(target.querySelector('[role="separator"]')).not.toBeNull()
    expect(focused()).toBe('Reply')
    unmount(c)
  })

  it('arrows, Home and End move the focus, skip the divider and wrap; app shortcuts do not fire', () => {
    const { c } = open()
    press('ArrowDown'); expect(focused()).toBe('Archive')
    press('ArrowDown'); expect(focused()).toBe('Delete')
    press('ArrowDown'); expect(focused()).toBe('Reply')
    press('ArrowUp'); expect(focused()).toBe('Delete')
    press('Home'); expect(focused()).toBe('Reply')
    press('End'); expect(focused()).toBe('Delete')
    press('d')
    expect(appKeys).toEqual([])
    unmount(c)
  })

  it('Enter acts on the focused item and closes', () => {
    const archive = vi.fn()
    const { c, onClose } = open({ Archive: archive })
    press('ArrowDown')
    ;(document.activeElement as HTMLButtonElement).click()
    expect(archive).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalled()
    unmount(c)
  })

  it('Escape closes without reaching the app, and focus goes back to the opener', () => {
    const { c, onClose } = open()
    press('Escape')
    expect(onClose).toHaveBeenCalled()
    expect(appKeys).toEqual([])
    unmount(c)
    expect(document.activeElement).toBe(opener)
  })

  it('Tab closes the menu', () => {
    const { c, onClose } = open()
    press('Tab')
    expect(onClose).toHaveBeenCalled()
    unmount(c)
  })

  it('an item that opens a dialog keeps the focus in that dialog', () => {
    const dialog = document.createElement('input')
    const { c } = open({ Archive: () => { document.body.appendChild(dialog); dialog.focus() } })
    press('ArrowDown')
    ;(document.activeElement as HTMLButtonElement).click()
    unmount(c)
    expect(document.activeElement).toBe(dialog)
  })
})

describe('ContextMenu as a primary menu', () => {
  it('carries an accessible name and shows each accelerator dimmed after the label', () => {
    const c = mount(ContextMenu, { target, props: {
      x: 10, y: 10, label: 'Main Menu',
      items: [{ label: 'Preferences', accel: 'Ctrl+,' }, { label: 'About Leoposta' }],
      onClose: vi.fn()
    } })
    flushSync()
    const menu = target.querySelector('[role="menu"]')!
    expect(menu.getAttribute('aria-label')).toBe('Main Menu')
    const [prefs, about] = [...menu.querySelectorAll('[role="menuitem"]')]
    expect(prefs.querySelector('.item-label')!.textContent).toBe('Preferences')
    expect(prefs.querySelector('.item-accel')!.textContent).toBe('Ctrl+,')
    expect(prefs.getAttribute('aria-keyshortcuts')).toBe('Control+,')
    expect(about.querySelector('.item-accel')).toBeNull()
    expect(about.hasAttribute('aria-keyshortcuts')).toBe(false)
    unmount(c)
  })
})

describe('a context menu with more rows than the window holds', () => {
  it('stays inside the window and scrolls', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ label: `Row ${i}`, action: () => {} }))
    const host = document.createElement('div')
    document.body.appendChild(host)
    const c = mount(ContextMenu, { target: host, props: { x: 100, y: 500, items } })
    flushSync()
    const el = host.querySelector<HTMLElement>('.context-menu')!
    expect(el.style.top).toBe('8px')
    expect(el.style.maxHeight).toBe(`${window.innerHeight - 16}px`)
    expect(el.style.overflowY).toBe('auto')
    unmount(c)
    host.remove()
  })
})
