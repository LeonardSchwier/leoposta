import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, failure, type Backend } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const shown = () => app.target.querySelector('.message-content')?.textContent || ''

describe('every message that becomes the open one gets its text', () => {
  it('a right-click or a drag on another row leaves the open message alone', async () => {
    backend = fakeBackend()
    app = await startApp()
    await app.click(app.row('1'))
    app.row('2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await app.settle()
    expect(getState().selectedMessageId).toBe('1')
    expect(app.target.querySelector('[role="menu"]')).not.toBeNull()
    app.row('3').dispatchEvent(new Event('dragstart', { bubbles: true }))
    await app.settle()
    expect(getState().selectedMessageId).toBe('1')
    expect(shown()).toContain('Body of 1')
  })

  it('d before the text of the clicked message arrived moves on and loads the next one', async () => {
    backend = fakeBackend()
    backend.answer = (c) => c.path === '/message/1' && c.method === 'GET' ? new Promise(() => {}) : undefined
    app = await startApp()
    await app.click(app.row('1'))
    await app.press('d', {}, document.body)
    await app.until(() => expect(shown()).toContain('Body of 2'))
  })

  it('a refused move before the text arrived reopens the message with its text', async () => {
    backend = fakeBackend()
    let first = true
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    backend.answer = async (c) => {
      if (c.path === '/message/1' && c.method === 'GET' && first) { first = false; await held }
      if (c.method === 'DELETE') { release(); await new Promise((r) => setTimeout(r, 20)); return failure(500, 'Over quota') }
      return undefined
    }
    app = await startApp()
    await app.click(app.row('1'))
    await app.press('d', {}, document.body)
    await app.until(() => expect(getState().selectedMessageId).toBe('1'))
    await app.until(() => expect(shown()).toContain('Body of 1'))
  })
})

describe('Ctrl and Cmd click', () => {
  for (const mod of ['ctrlKey', 'metaKey'] as const) {
    it(`${mod} adds one row to the selection and takes it out again`, async () => {
      backend = fakeBackend()
      app = await startApp()
      await app.click(app.row('1'))
      await app.click(app.row('3'), { [mod]: true })
      expect(getState().selectedIds).toEqual(['1', '3'])
      expect(shown()).toContain('Body of 3')
      await app.click(app.row('3'), { [mod]: true })
      expect(getState().selectedIds).toEqual(['1'])
      expect(shown()).toContain('Body of 1')
    })
  }
})
