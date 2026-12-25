import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, mail, FOLDERS, type Backend } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const subtitle = () => app.target.querySelector('.main-headerbar .headerbar-subtitle')?.textContent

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

