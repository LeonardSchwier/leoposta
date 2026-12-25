import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, mail, FOLDERS, type Backend } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const subtitle = () => app.target.querySelector('.main-headerbar .headerbar-subtitle')?.textContent
const title = () => app.target.querySelector('[data-testid="main-title"]')!.textContent
const custom = (id: string) => app.all('.folder-open').find((b) => b.getAttribute('title') === id)!

describe('the unread line in the header', () => {
  it('shows the unseen count of the open folder, as the sidebar badge does', async () => {
    backend = fakeBackend()
    backend.folders = FOLDERS.map((f) => f.id === 'INBOX' ? { ...f, unseen: 120 } : { ...f, unseen: 0 })
    app = await startApp()
    await app.until(() => expect(subtitle()).toBe('120 unread'))
    backend.folders = FOLDERS.map((f) => f.id === 'INBOX' ? { ...f, unseen: 4 } : { ...f, unseen: 0 })
    await app.click(app.row('1'))
    await app.press('u', {}, document.body)
    await app.until(() => expect(subtitle()).toBe('4 unread'))
  })
})

describe('a user folder named like a built-in view', () => {
  for (const name of ['calendar', 'contacts', 'scheduled', 'inbox', 'sent', 'archive', 'trash', 'drafts', 'flagged']) {
    it(`"${name}" opens the folder`, async () => {
      backend = fakeBackend()
      backend.folders = [...FOLDERS, { id: name, name }]
      backend.lists[name] = [mail('8', { folder: name })]
      app = await startApp()
      await app.click(custom(name))
      await app.until(() => expect(getState().messages.map((m) => m.id)).toEqual(['8']))
      expect(getState().activeFolder).toBe(name)
      expect(title()).toBe(name)
      expect(app.sidebar('Calendar').classList.contains('active')).toBe(false)
      expect(app.sidebar('Contacts').classList.contains('active')).toBe(false)
    })
  }

  it('the command palette has no "Go to Flagged" that would only show the Inbox', async () => {
    backend = fakeBackend()
    app = await startApp()
    await app.press('k', { ctrlKey: true }, document.body)
    const labels = app.all('.palette-item-label').map((e) => e.textContent)
    expect(labels).toContain('Go to Inbox')
    expect(labels).not.toContain('Go to Flagged')
  })
})

describe('folder names in the sidebar', () => {
  it('keep their leading digits', async () => {
    backend = fakeBackend()
    backend.folders = [...FOLDERS, { id: '2023 Invoices', name: '2023 Invoices' }, { id: '2024 Invoices', name: '2024 Invoices' }]
    app = await startApp()
    await app.until(() => expect(app.all('.folder-tree .folder-name').map((e) => e.textContent)).toEqual(['INBOX', 'Work', '2023 Invoices', '2024 Invoices']))
  })
})
