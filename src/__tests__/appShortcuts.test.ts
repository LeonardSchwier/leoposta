import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, type Backend } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const changes = () => backend.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/message/'))

describe('mail shortcuts outside the mail view', () => {
  for (const view of ['Calendar', 'Contacts']) {
    it(`do nothing to the hidden mail while ${view} is shown`, async () => {
      backend = fakeBackend()
      app = await startApp()
      await app.click(app.row('1'))
      await app.click(app.sidebar(view))
      for (const key of ['d', 'Delete', 'a', 's', 'u', 'v', 'j', 'k', 'r', 'ArrowDown', 'Escape']) await app.press(key, {}, document.body)
      expect(changes()).toEqual([])
      expect(getState().selectedMessageId).toBe('1')
      expect(getState().isComposing).toBe(false)
      expect(app.target.querySelector('[aria-label="Move to folder"]')).toBeNull()
    })
  }

  it('leave a focused <select> and Alt combinations alone', async () => {
    backend = fakeBackend()
    app = await startApp()
    await app.click(app.row('1'))
    const select = document.createElement('select')
    app.target.appendChild(select)
    await app.press('d', {}, select)
    await app.press('ArrowDown', {}, select)
    await app.press('d', { altKey: true }, document.body)
    await app.press('a', { altKey: true }, document.body)
    expect(changes()).toEqual([])
    expect(getState().selectedMessageId).toBe('1')
  })
})
