import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, mail, type Backend } from './appHarness'
import { getState, setActiveAccount } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const moves = () => backend.calls.filter((c) => c.path.endsWith('/move'))
const undo = () => app.all<HTMLButtonElement>('button').find((b) => b.textContent!.trim() === 'Undo')

describe('Undo and the account switch', () => {
  it('an Undo offered in one account is gone after switching to another', async () => {
    backend = fakeBackend()
    app = await startApp()
    await app.click(app.row('1'))
    await app.press('a', {}, document.body)
    await app.until(() => expect(undo()).toBeDefined())
    setActiveAccount('a2')
    await app.settle()
    expect(undo()).toBeUndefined()
    expect(moves()).toHaveLength(1)
  })

  it('an action that returns after the switch offers no Undo', async () => {
    backend = fakeBackend()
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    backend.answer = async (c) => { if (c.path.endsWith('/move')) await held; return undefined }
    app = await startApp()
    await app.click(app.row('1'))
    await app.press('a', {}, document.body)
    backend.lists.INBOX = [mail('7')]
    setActiveAccount('a2')
    await app.settle()
    release()
    await app.until(() => expect(app.target.textContent).toContain('Archived'))
    expect(undo()).toBeUndefined()
    expect(getState().messages.map((m) => m.id)).toEqual(['7'])
  })
})

describe('Calendar and Contacts after an account switch', () => {
  for (const [view, path] of [['Contacts', '/contacts/calendars'], ['Calendar', '/calendar/calendars']] as const) {
    it(`${view} loads again for the new account`, async () => {
      backend = fakeBackend()
      app = await startApp()
      await app.click(app.sidebar(view))
      const loads = () => backend.calls.filter((c) => c.path === path).map((c) => c.account)
      await app.until(() => expect(loads()).toContain('erika@example.test'))
      setActiveAccount('a2')
      await app.until(() => expect(loads()).toContain('max@example.test'))
      expect(app.sidebar(view).classList.contains('active')).toBe(true)
    })
  }
})
