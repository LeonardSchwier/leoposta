import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, mail, type Backend } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const searches = () => backend.calls.filter((c) => c.path === '/search')
const box = () => app.target.querySelector('[data-search-input]') as HTMLInputElement

async function search(text: string) {
  box().value = text
  box().dispatchEvent(new Event('input', { bubbles: true }))
  await app.until(() => expect(getState().messages.length).toBe(backend.lists.found.length))
  await app.settle()
}

async function start(found = [mail('2')]) {
  backend = fakeBackend()
  backend.lists.found = found
  backend.answer = (c) => c.path === '/search' ? { messages: backend.lists.found, total: backend.lists.found.length } : undefined
  app = await startApp()
}

describe('the open message while searching', () => {
  it('keeps its text when the search rows, which have no body, replace the list', async () => {
    await start()
    await app.click(app.row('2'))
    await app.until(() => expect(app.target.querySelector('.message-content')!.textContent).toContain('Body of 2'))
    await search('two')
    expect(searches()).toHaveLength(1)
    expect(getState().messages[0].bodyLoaded).toBe(true)
    expect(app.target.querySelector('.message-content')!.textContent).toContain('Body of 2')
  })
})

describe('reloads and clearing while searching', () => {
  const lists = () => backend.calls.filter((c) => c.path === '/messages').length
  const list = () => app.target.querySelector('.message-list') as HTMLElement

  it('Undo runs the search again instead of showing the folder under the search title', async () => {
    await start()
    await search('two')
    await app.click(app.row('2'))
    await app.press('a', {}, document.body)
    const before = lists()
    const searched = searches().length
    await app.click(app.all('button').find((b) => b.textContent!.trim() === 'Undo')!)
    await app.until(() => expect(searches().length).toBeGreaterThan(searched))
    expect(lists()).toBe(before)
    expect(getState().messages.map((m) => m.id)).toEqual(['2'])
  })

  it('coming back online while the copy is shown searches again', async () => {
    backend = fakeBackend()
    backend.lists.found = [mail('2')]
    backend.answer = (c) => c.path === '/search' ? { messages: backend.lists.found, total: 1 }
      : c.path === '/messages' ? { messages: backend.lists.INBOX, total: 3, offline: true } : undefined
    app = await startApp()
    await search('two')
    const before = lists()
    window.dispatchEvent(new Event('online'))
    await app.until(() => expect(searches()).toHaveLength(2))
    expect(lists()).toBe(before)
  })

  it('clearing with an old result open closes it instead of saying it left the folder', async () => {
    await start([mail('40')])
    await search('old')
    await app.click(app.row('40'))
    box().value = ''
    box().dispatchEvent(new Event('input', { bubbles: true }))
    await app.until(() => expect(getState().messages).toHaveLength(3))
    await app.settle()
    expect(getState().selectedMessageId).toBeNull()
    expect(app.target.textContent).not.toContain('no longer in this folder')
  })

  it('results start at the top', async () => {
    await start()
    list().scrollTop = 400
    const scrolled = list()
    await search('two')
    expect(list()).not.toBe(scrolled)
    expect(list().scrollTop).toBe(0)
  })

  it('Escape in the search field clears it', async () => {
    await start()
    await search('two')
    box().focus()
    await app.press('Escape')
    expect(box().value).toBe('')
    await app.until(() => expect(getState().messages).toHaveLength(3))
  })
})
