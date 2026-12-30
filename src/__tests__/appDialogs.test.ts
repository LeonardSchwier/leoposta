import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync, createRawSnippet } from 'svelte'
import FocusedDialog from './FocusedDialog.svelte'
import Dialog from '../components/Dialog.svelte'
import ShortcutsDialog from '../components/ShortcutsDialog.svelte'
import AboutDialog from '../components/AboutDialog.svelte'
import { SHORTCUT_GROUPS } from '../lib/shortcuts'
import { APP_REPO, APP_VERSION, APP_BUILD, versionLabel } from '../lib/appInfo'

let target: HTMLDivElement
let opener: HTMLButtonElement
let windowKeys: string[]
const onWindowKey = (e: KeyboardEvent) => windowKeys.push(e.key)

beforeEach(() => {
  opener = document.createElement('button')
  opener.textContent = 'opener'
  document.body.appendChild(opener)
  opener.focus()
  target = document.createElement('div')
  document.body.appendChild(target)
  windowKeys = []
  window.addEventListener('keydown', onWindowKey)
})
afterEach(() => {
  window.removeEventListener('keydown', onWindowKey)
  document.body.innerHTML = ''
})

const press = (key: string) => {
  ;(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  flushSync()
}
const body = createRawSnippet(() => ({ render: () => '<p><button type="button" class="inner">Inner</button></p>' }))

describe('Dialog', () => {
  it('keeps focus on a child that focuses itself and restores the opener', () => {
    const c = mount(FocusedDialog, { target })
    flushSync()
    expect(document.activeElement).toBe(target.querySelector('input'))
    unmount(c)
    expect(document.activeElement).toBe(opener)
  })

  it('is a labelled modal dialog that takes the focus and gives it back on close', () => {
    const c = mount(Dialog, { target, props: { label: 'Test Dialog', onClose: vi.fn(), children: body } })
    flushSync()
    const dialog = target.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-label')).toBe('Test Dialog')
    expect(dialog.contains(document.activeElement)).toBe(true)
    unmount(c)
    expect(document.activeElement).toBe(opener)
  })

  it('Escape, the Close button and a click on the backdrop close it', () => {
    const onClose = vi.fn()
    const c = mount(Dialog, { target, props: { label: 'Test Dialog', onClose, children: body } })
    flushSync()
    press('Escape')
    ;(target.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click()
    ;(target.querySelector('.dialog-back') as HTMLElement).click()
    ;(target.querySelector('[role="dialog"]') as HTMLElement).click()
    expect(onClose).toHaveBeenCalledTimes(3)
    unmount(c)
  })

  it('keeps keys inside: the mail shortcuts behind the dialog never see them', () => {
    const c = mount(Dialog, { target, props: { label: 'Test Dialog', onClose: vi.fn(), children: body } })
    flushSync()
    press('d')
    press('Escape')
    expect(windowKeys).toEqual([])
    unmount(c)
  })

  it('Tab stays inside the dialog', () => {
    const c = mount(Dialog, { target, props: { label: 'Test Dialog', onClose: vi.fn(), children: body } })
    flushSync()
    const close = target.querySelector('button[aria-label="Close"]') as HTMLButtonElement
    const inner = target.querySelector('button.inner') as HTMLButtonElement
    inner.focus()
    press('Tab')
    expect(document.activeElement).toBe(close)
    unmount(c)
  })
})

describe('Keyboard Shortcuts window', () => {
  it('lists every group and shortcut with its keys as keycaps', () => {
    const c = mount(ShortcutsDialog, { target, props: { onClose: vi.fn() } })
    flushSync()
    expect(target.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Keyboard Shortcuts')
    expect([...target.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(SHORTCUT_GROUPS.map((g) => g.title))
    const rows = [...target.querySelectorAll('[data-testid="shortcut"]')]
    expect(rows.map((r) => r.querySelector('.shortcut-label')!.textContent)).toEqual(SHORTCUT_GROUPS.flatMap((g) => g.shortcuts.map((s) => s.label)))
    const palette = rows.find((r) => r.textContent!.includes('Command palette'))!
    expect([...palette.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['Ctrl', 'K'])
    unmount(c)
  })
})

describe('About Leoposta', () => {
  it('shows the version with the build it was made from', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/)
    expect(APP_BUILD).toMatch(/^[0-9a-f]{7,12}$/)
    expect(versionLabel('1.2.3', 'abc1234')).toBe('1.2.3 (abc1234)')
    expect(versionLabel('1.2.3', '')).toBe('1.2.3')
    const c = mount(AboutDialog, { target, props: { onClose: vi.fn() } })
    flushSync()
    expect(target.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('About Leoposta')
    expect(target.querySelector('h2')!.textContent).toBe('Leoposta')
    expect(target.querySelector('[data-testid="app-version"]')!.textContent).toBe(versionLabel(APP_VERSION, APP_BUILD))
    unmount(c)
  })

  it('links to the project, its issues and the third-party notices, opening outside the app', () => {
    const c = mount(AboutDialog, { target, props: { onClose: vi.fn() } })
    flushSync()
    const links = [...target.querySelectorAll('a')]
    expect(links.map((a) => [a.textContent!.trim(), a.getAttribute('href')])).toEqual([
      ['Website', APP_REPO],
      ['Report an Issue', `${APP_REPO}/issues`],
      ['Third-Party Notices', `${APP_REPO}/blob/main/THIRD_PARTY_NOTICES.md`],
    ])
    for (const a of links) {
      expect(a.target).toBe('_blank')
      expect(a.rel).toContain('noopener')
    }
    expect(target.textContent).toMatch(/MIT/)
    expect(target.textContent).toMatch(/Adwaita icons by the GNOME Project, CC-BY-SA-3\.0-US/)
    unmount(c)
  })
})
