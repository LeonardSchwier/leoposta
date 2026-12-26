import { readFileSync } from 'node:fs'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { fakeBackend, failure, startApp } from './appHarness'
import { getState } from '../store'
import { shellState, windowControlsReady, type ShellAppearance, type ShellWindow } from '../lib/shell'

const queue = vi.hoisted(() => ({ waiting: 0 }))
vi.mock('../lib/offlineQueue', async (original) => ({
  ...await original<typeof import('../lib/offlineQueue')>(),
  queueCount: async () => queue.waiting,
  flushQueue: async () => ({ sent: 0, failed: 0 })
}))

let app: Awaited<ReturnType<typeof startApp>>
const invoked: string[] = []

const width = (w: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w })
afterEach(() => {
  app.stop()
  width(1024)
  queue.waiting = 0
  invoked.length = 0
  shellState.set(null)
  windowControlsReady.set(false)
  delete (window as ShellWindow).__TAURI_INTERNALS__
  document.documentElement.removeAttribute('data-backdrop')
})

async function start(w: number, answer?: (path: string) => unknown) {
  width(w)
  const backend = fakeBackend()
  backend.answer = (c) => c.path.startsWith('/smime/') ? failure(503, 'not part of this test') : answer?.(c.path)
  app = await startApp()
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.target.querySelector<T>(sel)
const button = (name: string, scope = '') => app.target.querySelector<HTMLButtonElement>(`${scope} button[aria-label="${name}"]`.trim())!
const shell = () => $('.app')!
const drawerOpen = () => shell().classList.contains('sidebar-open')
const openDrawer = async () => {
  const toggle = button('Show sidebar', '.main')
  toggle.focus()
  await app.click(toggle)
  return toggle
}
const resize = async (w: number) => {
  width(w)
  window.dispatchEvent(new Event('resize'))
  await app.settle()
}
const ctrl = (key: string) => app.press(key, { ctrlKey: true }, document.body)
const menu = (name: string) => $(`[role="menu"][aria-label="${name}"]`)
const entry = (label: string) => app.all('[role="menuitem"]').find((b) => b.textContent!.includes(label))!
const palette = async (label: string) => {
  await ctrl('k')
  await app.click(app.all('.palette-item-label').find((e) => e.textContent === label)!)
}
const simulateShell = async () => {
  ;(window as ShellWindow).__TAURI_INTERNALS__ = { invoke: async (_cmd, args) => { invoked.push(String(args?.action)); return true } }
  shellState.set({
    platform: 'linux', windowState: 'normal', buttonLayout: { start: ['close'], end: ['minimize'] },
    titlebarActions: { double: 'toggle-maximize', middle: 'none', right: 'menu' }, font: { family: 'Cantarell', sizePt: 11, textScale: 1 }
  } as unknown as ShellAppearance)
  windowControlsReady.set(true)
  await app.settle()
}

describe('the drawer never stays in front of what it opens', () => {
  it('Ctrl+N closes it, so that Compose is not inert', async () => {
    await start(700)
    await openDrawer()
    await ctrl('n')
    expect(getState().isComposing).toBe(true)
    expect(drawerOpen()).toBe(false)
    expect(!!$('main')!.inert).toBe(false)
  })

  for (const label of ['New Message', 'Go to Calendar', 'Go to Inbox', 'Subject 2', 'Open Preferences', 'Keyboard Shortcuts', 'About Leoposta']) {
    it(`the palette entry "${label}" closes it`, async () => {
      await start(700)
      await openDrawer()
      await palette(label)
      expect(drawerOpen()).toBe(false)
      expect(!!$('main')!.inert).toBe(false)
    })
  }

  it('Ctrl+, closes it, so that Preferences are not behind it', async () => {
    await start(700)
    await openDrawer()
    await ctrl(',')
    expect($('[role="dialog"][aria-label="Preferences"]')).not.toBeNull()
    expect(drawerOpen()).toBe(false)
  })

  it('F10 does nothing while a modal is open', async () => {
    await start(700)
    await ctrl('n')
    await app.press('F10', {}, document.body)
    expect(drawerOpen()).toBe(false)
    expect(menu('Main Menu')).toBeNull()
  })
})

describe('a dialog opened from the drawer menu gives focus back', () => {
  for (const [item, close] of [['Preferences', 'Close preferences'], ['About Leoposta', 'Close'], ['Keyboard Shortcuts', 'Close']]) {
    it(`${item}: to the Show sidebar button`, async () => {
      await start(700)
      const toggle = await openDrawer()
      await app.press('F10', {}, document.body)
      await app.click(entry(item))
      await app.settle()
      expect(drawerOpen()).toBe(false)
      const dialog = $('[role="dialog"]')!
      const press = async (el: HTMLElement) => {
        el.focus()
        await app.click(el)
      }
      const tab = dialog.querySelector<HTMLElement>('[role="tab"]:not([aria-selected="true"])')
      if (tab) await press(tab)
      await press(dialog.querySelector<HTMLElement>(`button[aria-label="${close}"]`)!)
      expect($('[role="dialog"]')).toBeNull()
      expect(document.activeElement).toBe(toggle)
    })
  }
})

describe('a layout change', () => {
  it('closes the main menu', async () => {
    await start(1024)
    await app.press('F10', {}, document.body)
    expect(menu('Main Menu')).not.toBeNull()
    await resize(700)
    expect(menu('Main Menu')).toBeNull()
  })

  it('closes the folder context menu, which would otherwise keep the keys while hidden', async () => {
    await start(1024)
    $('.folder-row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await app.settle()
    expect($('.context-menu')).not.toBeNull()
    await resize(700)
    expect($('.context-menu')).toBeNull()
  })

  it('keeps an open Snooze dialog and what was typed in it; Cancel forgets it', async () => {
    await start(1024)
    await app.click(app.row('1'))
    const pick = async () => {
      await app.click(button('Snooze', '.message-view'))
      await app.click(entry('Pick date and time'))
    }
    const field = () => $<HTMLInputElement>('[role="dialog"][aria-label="Snooze Until"] input')
    await pick()
    field()!.value = '2030-01-02T03:04'
    field()!.dispatchEvent(new Event('input', { bubbles: true }))
    await resize(420)
    expect(field()?.value).toBe('2030-01-02T03:04')
    await resize(1024)
    expect(field()?.value).toBe('2030-01-02T03:04')
    await app.click([...$('[role="dialog"]')!.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!)
    expect(field()).toBeNull()
    await pick()
    expect(field()!.value).toBe('')
  })
})

describe('window controls at the start side', () => {
  const starts = () => app.all('[data-testid="window-controls-start"]')

  it('are in the reading header bar when it is the only pane, and nowhere twice', async () => {
    await start(420)
    await app.click(app.row('1'))
    await simulateShell()
    expect(starts()).toHaveLength(1)
    expect(starts()[0].closest('.reading-headerbar')).not.toBeNull()
  })

  for (const w of [700, 420]) {
    it(`are in the drawer while it covers the panes (${w}px)`, async () => {
      await start(w)
      await simulateShell()
      await openDrawer()
      expect(starts()).toHaveLength(1)
      expect(starts()[0].closest('.sidebar')).not.toBeNull()
    })
  }
})

describe('banners above the header bars', () => {
  it('sit in a strip that moves the window', async () => {
    await start(1024, (path) => path === '/status' ? { damagedFiles: [{ name: 'rules.json', movedTo: '/tmp/rules.json.bad', at: '' }] } : undefined)
    await app.until(() => expect($('.damaged-note')).not.toBeNull())
    await simulateShell()
    const strip = $('.drag-strip')!
    expect(strip.contains($('.damaged-note'))).toBe(true)
    strip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 }))
    await app.settle()
    expect(invoked).toContain('toggle-maximize')
    invoked.length = 0
    for (const sel of ['.damaged-note button', '.damaged-note code']) {
      $(sel)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 }))
    }
    await app.settle()
    expect(invoked).toEqual([])
  })
})

describe('the bottom bar and the unsent badge', () => {
  it('the shell reserves room for the badge', async () => {
    queue.waiting = 2
    await start(420)
    await app.until(() => expect($('.queue-badge')).not.toBeNull())
    expect(shell().classList.contains('queued')).toBe(true)
  })
})

describe('the unfocused window', () => {
  it('does not dim the Snooze menu or dialog, only the buttons', async () => {
    await start(1024)
    await app.click(app.row('1'))
    await app.click(button('Snooze', '.message-view'))
    document.documentElement.setAttribute('data-backdrop', '')
    const css = readFileSync('src/components/MessageView.svelte', 'utf8').split('<style>')[1]
    const dimmed = [...css.matchAll(/([^{}\n]*data-backdrop[^{}]*)\{/g)].map((m) => m[1].replace(/:global\(([^()]*(?:\([^()]*\))?[^()]*)\)/g, '$1').trim())
    expect(dimmed.length).toBeGreaterThan(0)
    for (const sel of dimmed) {
      expect(button('Reply', '.message-view').closest(sel), sel).not.toBeNull()
      expect(menu('Snooze')!.closest(sel), sel).toBeNull()
    }
  })
})
