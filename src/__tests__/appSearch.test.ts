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
