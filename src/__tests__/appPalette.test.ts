import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, mail, type Backend } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const palette = () => app.press('k', { ctrlKey: true }, document.body)
const labels = () => app.all('.palette-item-label').map((e) => e.textContent!)

describe('command palette', () => {
  it('offers the messages of the folder that is open now, not the first one it saw', async () => {
    backend = fakeBackend()
    backend.lists.Work = [mail('8', { folder: 'Work' })]
    app = await startApp()
    await palette()
    expect(labels()).toContain('Subject 1')
    await palette()
    await app.click(app.all('.folder-open').find((b) => b.getAttribute('title') === 'Work')!)
    await app.until(() => expect(getState().messages.map((m) => m.id)).toEqual(['8']))
    await palette()
    expect(labels()).toContain('Subject 8')
    expect(labels()).not.toContain('Subject 1')
  })
})
