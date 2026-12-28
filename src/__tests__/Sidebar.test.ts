import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import Sidebar from '../components/Sidebar.svelte'

const folders = [
  { id: 'INBOX', name: 'INBOX', parentId: null, specialUse: '\\Inbox' },
  { id: 'Projects', name: 'Projects', parentId: null },
  { id: 'Projects/2026', name: '2026', parentId: 'Projects' },
  { id: 'Projects/2026/Q1', name: 'Q1', parentId: 'Projects/2026' },
  { id: 'INBOX.Clients', name: 'Clients', parentId: 'INBOX', delimiter: '.' },
  { id: 'INBOX.Clients.Acme', name: 'Acme', parentId: 'INBOX.Clients', delimiter: '.' }
]

let target: HTMLDivElement
let app: ReturnType<typeof mount>
let selected: string[]

function names(): string[] {
  return [...target.querySelectorAll('.folder-tree .folder-name')].map((e) => e.textContent!.trim())
}
function toggleFor(label: string): HTMLButtonElement {
  const t = target.querySelector(`button.folder-toggle[aria-label$=" ${label}"]`)
  if (!t) throw new Error('no toggle for ' + label)
  return t as HTMLButtonElement
}

const noop = () => {}
const handlers = {
  onCompose: noop, onSettings: noop, onNewFolder: noop,
  onNewSubFolder: noop, onRenameFolder: noop, onDeleteFolder: noop
}

beforeEach(() => {
  localStorage.clear()
  selected = []
  target = document.createElement('div')
  document.body.appendChild(target)
  app = mount(Sidebar, {
    target,
    props: { ...handlers, folders, onFolderSelect: (id: string) => selected.push(id) }
  })
  flushSync()
})
afterEach(() => {
  unmount(app)
  target.remove()
})

describe('Sidebar folder tree', () => {
  it('expands and collapses a parent via its toggle without navigating', () => {
    expect(names()).toEqual(['Projects', 'Clients'])
    const t = toggleFor('Projects')
    expect(t.getAttribute('aria-expanded')).toBe('false')
    t.click(); flushSync()
    expect(names()).toEqual(['Projects', '2026', 'Clients'])
    expect(toggleFor('Projects').getAttribute('aria-expanded')).toBe('true')
    expect(selected).toEqual([])

    toggleFor('2026').click(); flushSync()
    expect(names()).toEqual(['Projects', '2026', 'Q1', 'Clients'])

    toggleFor('Projects').click(); flushSync()
    expect(names()).toEqual(['Projects', 'Clients'])
    expect(selected).toEqual([])
  })

  it('shows "." delimiter subfolders of INBOX and expands them', () => {
    toggleFor('Clients').click(); flushSync()
    expect(names()).toContain('Acme')
  })

  it('clicking the folder name opens the folder', () => {
    const row = [...target.querySelectorAll('.folder-tree .folder-open')]
      .find((e) => e.textContent!.includes('Projects')) as HTMLElement
    row.click(); flushSync()
    expect(selected).toEqual(['Projects'])
  })

  it('a \\Noselect parent only expands/collapses and never opens (no SELECT)', () => {
    unmount(app)
    target.innerHTML = ''
    app = mount(Sidebar, {
      target,
      props: {
        ...handlers,
        folders: [
          { id: 'INBOX.Shared', name: 'Shared', parentId: 'INBOX', delimiter: '.', noselect: true },
          { id: 'INBOX.Shared.Team', name: 'Team', parentId: 'INBOX.Shared', delimiter: '.' }
        ],
        onFolderSelect: (id: string) => selected.push(id)
      }
    })
    flushSync()
    const open = () => [...target.querySelectorAll('.folder-tree .folder-open')]
      .find((e) => e.textContent!.includes('Shared')) as HTMLElement
    open().click(); flushSync()
    expect(names()).toEqual(['Shared', 'Team'])
    open().click(); flushSync()
    expect(names()).toEqual(['Shared'])
    expect(selected).toEqual([])
  })

  it('offers "New Folder" even when there are no custom folders yet', () => {
    unmount(app)
    target.innerHTML = ''
    let created = 0
    app = mount(Sidebar, {
      target,
      props: { ...handlers, onNewFolder: () => { created++ }, folders: [folders[0]], onFolderSelect: () => {} }
    })
    flushSync()
    const add = target.querySelector('button[aria-label="New folder"]') as HTMLButtonElement
    expect(add).toBeTruthy()
    add.click(); flushSync()
    expect(created).toBe(1)
    const label = [...target.querySelectorAll('.section-label')].find((e) => e.textContent!.includes('Folders'))!
    label.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    flushSync()
    const item = [...target.querySelectorAll('.context-menu-item')].find((e) => e.textContent!.includes('New Folder')) as HTMLElement
    expect(item).toBeTruthy()
    item.click(); flushSync()
    expect(created).toBe(2)
  })

  it('a renamed folder keeps its children expanded under the new path', async () => {
    unmount(app)
    target.innerHTML = ''
    const before = [
      { id: 'Old', name: 'Old', parentId: null, delimiter: '/' },
      { id: 'Old/Child', name: 'Child', parentId: 'Old', delimiter: '/' }
    ]
    const after = [
      { id: 'New', name: 'New', parentId: null, delimiter: '/' },
      { id: 'New/Child', name: 'Child', parentId: 'New', delimiter: '/' }
    ]
    const onRenameFolder = vi.fn(async () => 'New')
    app = mount(Sidebar, { target, props: { ...handlers, folders: before, onFolderSelect: () => {}, onRenameFolder } })
    flushSync()
    toggleFor('Old').click(); flushSync()
    expect(names()).toEqual(['Old', 'Child'])
    const row = target.querySelector('.folder-tree .folder-row') as HTMLElement
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    flushSync()
    ;([...target.querySelectorAll('.context-menu-item')].find((e) => e.textContent!.includes('Rename')) as HTMLElement).click()
    await vi.waitFor(() => expect(onRenameFolder).toHaveBeenCalled())
    await onRenameFolder.mock.results[0]!.value
    unmount(app)
    target.innerHTML = ''
    app = mount(Sidebar, { target, props: { ...handlers, folders: after, onFolderSelect: () => {} } })
    flushSync()
    expect(names()).toEqual(['New', 'Child'])
  })

  it('shows each folder\'s own unread count from the folder list', () => {
    unmount(app)
    target.innerHTML = ''
    app = mount(Sidebar, {
      target,
      props: {
        ...handlers, onFolderSelect: () => {},
        folders: [
          { id: 'INBOX', name: 'INBOX', unseen: 3 },
          { id: 'Sent', name: 'Sent', specialUse: '\\Sent', unseen: 0 },
          { id: 'Trash', name: 'Trash', specialUse: '\\Trash', unseen: 1 },
          { id: 'Work', name: 'Work', unseen: 7 }
        ]
      }
    })
    flushSync()
    const badge = (label: string) =>
      [...target.querySelectorAll('.folder-item, .folder-open')]
        .find((e) => e.querySelector('.folder-name')!.textContent!.trim() === label)!
        .querySelector('.badge')?.textContent?.trim() ?? null
    expect(badge('Inbox')).toBe('3')
    expect(badge('Sent')).toBe(null)
    expect(badge('Trash')).toBe('1')
    expect(badge('Work')).toBe('7')
  })

  it('persists expansion state to localStorage', () => {
    toggleFor('Projects').click(); flushSync()
    unmount(app)
    target.innerHTML = ''
    app = mount(Sidebar, { target, props: { ...handlers, folders, onFolderSelect: () => {} } })
    flushSync()
    expect(names()).toContain('2026')
  })
})

describe('Sidebar drop-target highlight', () => {
  function dragEvent(type: string): Event {
    const e = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['text/plain'], dropEffect: 'none', getData: () => '' } })
    return e
  }
  const projectsRow = () => [...target.querySelectorAll('.folder-tree .folder-row')]
    .find((e) => e.textContent!.includes('Projects')) as HTMLElement

  it('lights up on dragover and clears when the drag ends elsewhere (Escape, drop outside)', () => {
    projectsRow().dispatchEvent(dragEvent('dragover'))
    flushSync()
    expect(projectsRow().classList.contains('drop-target')).toBe(true)
    window.dispatchEvent(dragEvent('dragend'))
    flushSync()
    expect(target.querySelector('.drop-target')).toBeNull()

    projectsRow().dispatchEvent(dragEvent('dragover'))
    flushSync()
    expect(projectsRow().classList.contains('drop-target')).toBe(true)
    document.body.dispatchEvent(dragEvent('drop'))
    flushSync()
    expect(target.querySelector('.drop-target')).toBeNull()
  })
})

describe('Sidebar in the GNOME sidebar style (docs/design/native-ui.md §4.4)', () => {
  const PICTOGRAPH = /\p{Extended_Pictographic}/u
  const iconsOf = (selector: string) =>
    [...target.querySelectorAll(selector)].map((row) => row.querySelector('[data-icon]')?.getAttribute('data-icon'))

  it('mailboxes and app views carry symbolic icons, never emoji', () => {
    expect(iconsOf('.folder-item')).toEqual(['calendar', 'contacts', 'tasks', 'inbox', 'send', 'scheduled', 'edit', 'archive', 'junk', 'trash'])
    expect(iconsOf('.folder-tree .folder-open')).toEqual(['folder', 'folder'])
    expect(target.querySelector('.sidebar')!.textContent).not.toMatch(PICTOGRAPH)
    const add = target.querySelector('button.section-add') as HTMLButtonElement
    expect(add.querySelector('[data-icon="add"]')).not.toBeNull()
    expect(add.textContent!.trim()).toBe('')
  })

  it('the tree expander is the pan-end icon and turns when open', () => {
    const t = toggleFor('Projects')
    expect(t.querySelector('[data-icon="expander"]')).not.toBeNull()
    expect(t.querySelector('.chevron.open')).toBeNull()
    t.click(); flushSync()
    expect(toggleFor('Projects').querySelector('.chevron.open [data-icon="expander"], .chevron.open[data-icon="expander"]')).not.toBeNull()
  })

  it('New Message is a named icon button in the folder header bar', () => {
    unmount(app)
    target.innerHTML = ''
    let composed = 0
    app = mount(Sidebar, { target, props: { ...handlers, onCompose: () => { composed++ }, folders, onFolderSelect: () => {} } })
    flushSync()
    const btn = target.querySelector('header.sidebar-headerbar button.compose-btn') as HTMLButtonElement
    expect(target.querySelector('header.sidebar-headerbar .title')?.textContent?.trim()).toBe('')
    expect(btn).not.toBeNull()
    expect(btn.getAttribute('aria-label')).toBe('New Message')
    expect(btn.title).toMatch(/New Message/)
    expect(btn.querySelector('[data-icon="compose"]')).not.toBeNull()
    btn.click()
    expect(composed).toBe(1)
  })

  it('the main menu sits at the end of the folder header bar and replaces the Settings row', () => {
    unmount(app)
    target.innerHTML = ''
    const calls: string[] = []
    app = mount(Sidebar, { target, props: {
      ...handlers, folders, onFolderSelect: () => {},
      onSettings: () => { calls.push('preferences') },
      onShortcuts: () => { calls.push('shortcuts') },
      onAbout: () => { calls.push('about') }
    } })
    flushSync()
    expect(target.querySelector('.settings-btn, .sidebar-footer')).toBeNull()
    const btn = target.querySelector('header.sidebar-headerbar .end button.primary-menu-btn') as HTMLButtonElement
    expect(btn.getAttribute('aria-label')).toBe('Main Menu')
    expect(btn.title).toBe('Main Menu')
    expect(btn.getAttribute('aria-haspopup')).toBe('menu')
    expect(btn.getAttribute('aria-expanded')).toBe('false')
    expect(btn.querySelector('[data-icon="menu"]')).not.toBeNull()

    const pick = (label: string) => {
      btn.click(); flushSync()
      expect(btn.getAttribute('aria-expanded')).toBe('true')
      const menu = target.querySelector('[role="menu"][aria-label="Main Menu"]')!
      const items = [...menu.querySelectorAll('[role="menuitem"]')]
      expect(items.map((i) => [i.querySelector('.item-label')!.textContent, i.querySelector('.item-accel')?.textContent ?? null]))
        .toEqual([['Preferences', 'Ctrl+,'], ['Keyboard Shortcuts', 'Ctrl+?'], ['About Leoposta', null]])
      ;(items.find((i) => i.textContent!.includes(label)) as HTMLElement).click()
      flushSync()
      expect(target.querySelector('[role="menu"]')).toBeNull()
      expect(btn.getAttribute('aria-expanded')).toBe('false')
    }
    pick('Preferences')
    pick('Keyboard Shortcuts')
    pick('About Leoposta')
    expect(calls).toEqual(['preferences', 'shortcuts', 'about'])
  })

  it('menuOpen opens the main menu from outside (F10)', () => {
    unmount(app)
    target.innerHTML = ''
    app = mount(Sidebar, { target, props: { ...handlers, folders, onFolderSelect: () => {}, menuOpen: true } })
    flushSync()
    expect(target.querySelector('[role="menu"][aria-label="Main Menu"]')).not.toBeNull()
    expect(target.querySelector('.primary-menu-btn')!.getAttribute('aria-expanded')).toBe('true')
  })
})
