import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>

const width = (w: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w })
afterEach(() => { app.stop(); width(1024) })

async function start(w: number) {
  width(w)
  fakeBackend()
  app = await startApp()
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.target.querySelector<T>(sel)
const named = (name: string, scope = '') => app.all<HTMLButtonElement>(`${scope} button[aria-label="${name}"]`.trim())
const shell = () => $('.app')!
const blocked = () => !!$('main')!.inert

describe('per-pane header bars', () => {
  it('gives the list and the reading pane their own header bar, with one title', async () => {
    await start(1024)
    expect(shell().dataset.layout).toBe('wide')
    expect($('.message-list-container header.main-headerbar.list-headerbar [data-testid="main-title"]')!.textContent!.trim()).toBe('Inbox')
    expect(app.all('[data-testid="main-title"]')).toHaveLength(1)
    expect($('.message-list-container h2.folder-title')).not.toBeNull()
    expect($('.reading-empty header.reading-headerbar')).not.toBeNull()
    await app.click(app.row('1'))
    expect($('.message-view header.reading-headerbar [role="toolbar"][aria-label="Message actions"] button[aria-label="Delete"]')).not.toBeNull()
    expect($('.reading-bottombar')).toBeNull()
    expect(named('Show sidebar')).toHaveLength(0)
  })

  it('keeps one app header bar for the calendar', async () => {
    await start(1024)
    await app.click(app.sidebar('Calendar'))
    expect(app.all('header.main-headerbar')).toHaveLength(1)
    expect($('[data-testid="main-title"]')!.textContent!.trim()).toBe('Calendar')
  })
})

describe('medium layout: the folder pane is an overlay', () => {
  it('opens from the list header bar, takes focus and blocks the panes behind it; Escape closes it and focus returns', async () => {
    await start(700)
    expect(shell().dataset.layout).toBe('medium')
    const toggle = named('Show sidebar', '.list-headerbar')[0]
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.focus()
    await app.click(toggle)
    expect(shell().classList.contains('sidebar-open')).toBe(true)
    expect(blocked()).toBe(true)
    expect(document.activeElement!.closest('.sidebar')).not.toBeNull()
    await app.press('d', {}, document.body)
    expect(getState().messages).toHaveLength(3)
    await app.press('Escape', {}, document.body)
    expect(shell().classList.contains('sidebar-open')).toBe(false)
    expect(blocked()).toBe(false)
    expect(document.activeElement).toBe(toggle)
  })

  it('closes when a folder is chosen, on the dimmed area and with its own button', async () => {
    await start(700)
    const open = () => app.click(named('Show sidebar', '.main')[0])
    await open()
    await app.click(app.sidebar('Calendar'))
    expect(shell().classList.contains('sidebar-open')).toBe(false)
    expect($('[data-testid="main-title"]')!.textContent!.trim()).toBe('Calendar')
    await open()
    await app.click($('.sidebar-scrim')!)
    expect(shell().classList.contains('sidebar-open')).toBe(false)
    await open()
    await app.click(named('Hide sidebar', '.sidebar')[0])
    expect(shell().classList.contains('sidebar-open')).toBe(false)
  })

  it('F10 opens the sidebar together with the main menu', async () => {
    await start(700)
    await app.press('F10', {}, document.body)
    await app.until(() => expect($('[role="menu"][aria-label="Main Menu"]')).not.toBeNull())
    expect(shell().classList.contains('sidebar-open')).toBe(true)
  })

  it('offers New Message in the list header bar', async () => {
    await start(700)
    await app.click(named('New Message', '.list-headerbar')[0])
    expect(getState().isComposing).toBe(true)
  })

  it('a resize to the wide layout puts the sidebar back in place', async () => {
    await start(700)
    await app.click(named('Show sidebar', '.main')[0])
    width(1024)
    window.dispatchEvent(new Event('resize'))
    await app.settle()
    expect(shell().dataset.layout).toBe('wide')
    expect(shell().classList.contains('sidebar-open')).toBe(false)
    expect(blocked()).toBe(false)
  })
})

describe('narrow layout: one pane at a time', () => {
  it('moves the message actions to a bottom bar, with a back button in the header bar', async () => {
    await start(420)
    expect(shell().dataset.layout).toBe('narrow')
    expect($('.reading-empty')).toBeNull()
    await app.click(app.row('1'))
    expect($('.reading-headerbar [role="toolbar"]')).toBeNull()
    expect($('.reading-bottombar [role="toolbar"][aria-label="Message actions"] button[aria-label="Archive"]')).not.toBeNull()
    await app.click(named('Back to message list', '.reading-headerbar')[0])
    expect($('.message-view')).toBeNull()
  })
})
