// @vitest-environment jsdom
// The right-click menu is a real menu for keyboard and screen-reader users:
// role="menu" with menuitems, focus moves into it, arrows/Home/End move
// (skipping dividers, wrapping), Enter acts, Escape and Tab close it and give
// focus back to where it was. While open it owns the keyboard: the app's
// shortcuts (d = delete, Escape = deselect) do not fire behind it.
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
    ;(document.activeElement as HTMLButtonElement).click() // what Enter does on a button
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
