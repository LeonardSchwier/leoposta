import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, failure, mail, type Backend, type Call } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const A = 'erika@example.test'
const B = 'max@example.test'
const boxes = (c: Call) => (c.account === B ? [mail('1', { subject: 'Subject of Max', date: '2026-12-01T09:00:00Z' })] : [mail('1')])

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

  it('leaves for one inbox again', async () => {
    await openAll()
    await app.click(app.sidebar('Inbox'))
    expect(getState().unified).toBe(false)
    expect(app.all('.account-mark')).toHaveLength(0)
  })
})
