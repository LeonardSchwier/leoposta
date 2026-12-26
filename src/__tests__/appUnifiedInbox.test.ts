import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, failure, mail, type Backend, type Call } from './appHarness'
import { getState, setActiveAccount, selectMessage, focusAccountOf, updateMessage } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const A = 'erika@example.test'
const B = 'max@example.test'
const boxes = (c: Call) => (c.account === B ? [mail('1', { subject: 'Subject of Max', fromAddress: 'muster@example.test', date: '2026-12-01T09:00:00Z' })] : [mail('1')])

async function openAll(answer: (c: Call) => unknown = () => undefined) {
  backend = fakeBackend()
  backend.answer = (c) => answer(c) ?? (c.path === '/messages' ? { messages: boxes(c), total: 1 } : undefined)
  app = await startApp()
  await app.click(app.sidebar('All Inboxes'))
}

const sent = (suffix: string) => backend.calls.filter((c) => c.path.endsWith(suffix)).map((c) => `${c.account} ${c.path}`)

describe('All Inboxes', () => {
  it('lists both accounts although their message numbers are the same, without a search field', async () => {
    await openAll()
    expect(app.all('.message-row').map((r) => r.querySelector('.account-mark')?.getAttribute('title'))).toEqual([B, A])
    expect(app.all('[data-search-input]')).toHaveLength(0)
  })

  it('opens, stars and archives a row on its own account', async () => {
    await openAll()
    await app.click(app.row('of Max'))
    await app.until(() => expect(sent('/message/1')).toContain(`${B} /message/1`))
    expect(getState().activeAccountId).toBe('a2')
    expect(getState().unified).toBe(true)
    await app.click(app.row('1').querySelector('.star-btn')!)
    expect(sent('/flags').at(-1)).toBe(`${A} /message/1/flags`)
    await app.press('a', {}, document.body)
    expect(sent('/move')).toEqual([`${B} /message/1/move`])
    expect(app.all('.message-row')).toHaveLength(1)
  })

  it('names a failing account and keeps the other one', async () => {
    await openAll((c) => (c.path === '/messages' && c.account === B ? failure(500, 'refused') : undefined))
    expect(app.all('.message-row')).toHaveLength(1)
    expect(app.target.textContent).toContain(`Could not load ${B}: refused`)
  })

  it('keeps every row when All Inboxes is chosen again', async () => {
    await openAll()
    await app.click(app.sidebar('All Inboxes'))
    expect(app.all('.message-row')).toHaveLength(2)
  })

  it('leaves for one inbox again', async () => {
    await openAll()
    await app.click(app.sidebar('Inbox'))
    expect(getState().unified).toBe(false)
    expect(app.all('.account-mark')).toHaveLength(0)
  })
})

const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)!
const menu = async (row: Element, label: string) => {
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await app.settle()
  await app.click([...document.querySelectorAll('.context-menu .context-menu-item')].find((i) => i.querySelector('.item-label')?.textContent?.trim() === label)!)
}
const posted = () => backend.calls.filter((c) => c.path === '/send').map((c) => c.account)

describe('the account a message is written from', () => {
  it('stays the one a new message was opened in', async () => {
    backend = fakeBackend()
    app = await startApp()
    await app.press('n', {}, document.body)
    setActiveAccount('a2')
    await app.settle()
    const to = app.target.querySelector<HTMLInputElement>('#compose-to')!
    to.value = 'muster@example.test'
    to.dispatchEvent(new Event('input', { bubbles: true }))
    await app.settle()
    await app.click(button('Send'))
    await app.until(() => expect(posted()).toEqual([A]))
  })

  it('is the row\'s own for a reply on an unopened row, which leaves the open message alone', async () => {
    await openAll()
    await app.click(app.row('1'))
    await menu(app.row('of Max'), 'Reply')
    await app.until(() => expect(app.target.querySelector('.modal.compose')).not.toBeNull())
    expect(getState().activeAccountId).toBe('a1')
    selectMessage(getState().messages[1].id)
    await app.settle()
    await app.click(button('Send'))
    await app.until(() => expect(posted()).toEqual([B]))
  })

  it('offers the folders of the row for Move to without switching the account', async () => {
    await openAll()
    await app.click(app.row('1'))
    await menu(app.row('of Max'), 'Move to…')
    await app.until(() => expect(backend.calls.filter((c) => c.path === '/folders').at(-1)?.account).toBe(B))
    expect(getState().activeAccountId).toBe('a1')
  })

  it('unlocks the key of the open message\'s account', async () => {
    await openAll((c) => (c.path === '/message/1' ? { body: '', flags: ['\\Seen'], pgp: { encrypted: true, decrypted: false, error: 'pgp_locked' } } : undefined))
    await app.click(app.row('of Max'))
    await app.until(() => expect(app.target.querySelector('.pgp-unlock input')).not.toBeNull())
    focusAccountOf(getState().messages[1].id)
    updateMessage(getState().messages[0].id, {})
    await app.settle()
    const field = app.target.querySelector<HTMLInputElement>('.pgp-unlock input')!
    field.value = 'secret'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await app.settle()
    await app.click(button('Unlock'))
    expect(backend.calls.filter((c) => c.path === '/pgp/unlock').map((c) => c.account)).toEqual([B])
  })
})

describe('All Inboxes while it loads', () => {
  it('a message removed while the next page loads stays removed', async () => {
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    let pages = 0
    const own = [mail('1'), mail('2')]
    backend = fakeBackend()
    backend.answer = async (c) => {
      if (c.path !== '/messages') return undefined
      if (c.account === B) return { messages: [], total: 0 }
      if (c.query.get('offset') === null) return { messages: own, total: 3 }
      if (pages++ === 0) await held
      return { messages: [mail('3')], total: 3 }
    }
    app = await startApp()
    await app.click(app.sidebar('All Inboxes'))
    await app.click(button('Load more'))
    await app.click(app.row('1'))
    await app.press('a', {}, document.body)
    release()
    await app.until(() => expect(app.row('3')).toBeDefined())
    expect(app.row('1')).toBeUndefined()
  })

  it('reloads after reconnecting and drops the offline notice', async () => {
    let offline = false
    await openAll((c) => (c.path === '/messages' ? { messages: boxes(c), total: 1, offline } : undefined))
    offline = true
    window.dispatchEvent(new Event('focus'))
    await app.until(() => expect(app.target.textContent).toContain('Offline —'))
    expect(app.target.textContent).toContain('Offline')
    offline = false
    window.dispatchEvent(new Event('online'))
    await app.until(() => expect(app.target.textContent).not.toContain('Offline —'))
  })
})
