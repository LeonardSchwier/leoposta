import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { fakeBackend, startApp, mail, FOLDERS, type Call } from './appHarness'

beforeAll(async () => { await import('../App.svelte') }, 60_000)

let stop = () => {}
afterEach(() => stop())

const listeners: (() => void)[] = []
class ListeningEventSource {
  constructor(readonly url: string) {}
  addEventListener(type: string, run: () => void) { if (type === 'mailbox-update') listeners.push(run) }
  close() {}
}

describe('a list answer that was asked for before a message left the folder', () => {
  it.each([
    ['woken from Snoozed', 'Snoozed'],
    ['snoozed out of the inbox', 'INBOX']
  ])('does not bring back the row of a message %s', async (_, folder) => {
    const backend = fakeBackend()
    vi.stubGlobal('EventSource', ListeningEventSource)
    listeners.length = 0
    const list = [mail('1', { folder }), mail('2', { folder })]
    backend.folders = [...FOLDERS, { id: 'Snoozed', name: 'Snoozed' }]
    backend.lists[folder] = list
    let hold = false
    let release = () => {}
    const snoozeRoute = (c: Call) => /^\/message\/[^/]+\/snooze$/.test(c.path)
    backend.answer = async (c: Call) => {
      if (snoozeRoute(c)) return c.method === 'GET' ? { snoozed: { id: 'r1', until: Date.UTC(2040, 0, 1) } } : { success: true, moved: true }
      if (!hold || c.path !== '/messages') return undefined
      hold = false
      await new Promise<void>((r) => { release = r })
      return { messages: list, total: list.length }
    }
    const app = await startApp()
    stop = app.stop
    const folderButton = () => app.all('.sidebar button').find((found) => found.textContent!.trim() === 'Snoozed')!
    if (folder !== 'INBOX') {
      await app.until(() => expect(folderButton()).toBeTruthy())
      await app.click(folderButton())
    }
    await app.until(() => expect(app.row('1')).toBeTruthy())
    await app.click(app.row('1'))

    const button = (label: string) => app.all('button, [role="menuitem"]').find((found) => found.getAttribute('aria-label') === label || found.textContent!.trim().startsWith(label + ' ('))
      ?? app.all('.message-view button').find((found) => found.textContent!.trim() === label)!
    const leave = folder === 'INBOX' ? 'Tomorrow morning' : 'Wake Now'
    if (folder === 'INBOX') {
      await app.until(() => expect(button('Snooze')).toBeTruthy())
      await app.click(button('Snooze'))
    }
    await app.until(() => expect(button(leave)).toBeTruthy())

    hold = true
    for (const run of listeners) run()
    await app.until(() => expect(hold).toBe(false))
    await app.click(button(leave))
    await app.until(() => expect(app.row('1')).toBeUndefined())
    release()
    await app.settle()
    expect(app.row('1')).toBeUndefined()
    expect(app.row('2')).toBeTruthy()
  })

  it('does not add the row back when it arrives in an older next page', async () => {
    const backend = fakeBackend()
    const [first, second, third] = ['1', '2', '3'].map((n) => mail(n, { folder: 'Snoozed' }))
    backend.folders = [...FOLDERS, { id: 'Snoozed', name: 'Snoozed' }]
    let asked = 0
    let release = () => {}
    backend.answer = async (c: Call) => {
      if (/^\/message\/[^/]+\/snooze$/.test(c.path)) return c.method === 'GET' ? { snoozed: { id: 'r1', until: Date.UTC(2040, 0, 1) } } : { success: true, moved: true }
      if (c.path !== '/messages' || c.query.get('folder') !== 'Snoozed') return undefined
      if (c.query.get('offset') === '0' || !c.query.get('offset')) return { messages: [first, second], total: 3 }
      if (asked++ > 0) return { messages: [third], total: 2 }
      await new Promise<void>((r) => { release = r })
      return { messages: [first, third], total: 3 }
    }
    const app = await startApp()
    stop = app.stop
    const folderButton = () => app.all('.sidebar button').find((found) => found.textContent!.trim() === 'Snoozed')!
    await app.until(() => expect(folderButton()).toBeTruthy())
    await app.click(folderButton())
    await app.until(() => expect(app.row('1')).toBeTruthy())
    await app.click(app.row('1'))
    const wake = () => app.all('.message-view button').find((found) => found.textContent!.trim() === 'Wake Now')!
    await app.until(() => expect(wake()).toBeTruthy())

    await app.click(app.all('.load-more')[0])
    await app.until(() => expect(asked).toBe(1))
    await app.click(wake())
    await app.until(() => expect(app.row('1')).toBeUndefined())
    release()
    await app.until(() => expect(app.row('3')).toBeTruthy())
    expect(app.row('1')).toBeUndefined()
  })
})

it('a wake response after switching folders cannot remove the new row with the same UID', async () => {
  const backend = fakeBackend()
  backend.folders.push({ id: 'Snoozed', name: 'Snoozed' })
  backend.lists.Snoozed = [mail('1', { folder: 'Snoozed' })]
  backend.lists.Archive = [mail('1', { folder: 'Archive' })]
  let release!: () => void
  backend.answer = async c => {
    if (c.path.endsWith('/snooze')) return { snoozed: { id: 'r1', until: Date.UTC(2040, 0, 1) } }
    if (c.path.endsWith('/wake')) {
      await new Promise<void>(r => { release = r })
      return { success: true }
    }
  }
  const app = await startApp()
  stop = app.stop
  await app.click(app.all('.sidebar button').find(b => b.textContent!.trim() === 'Snoozed')!)
  await app.click(app.row('1'))
  const wake = () => app.all('.message-view button').find(b => b.textContent!.trim() === 'Wake Now')!
  await app.until(() => expect(wake()).toBeTruthy())
  await app.click(wake())
  await app.click(app.sidebar('Archive'))
  await app.until(() => expect(app.row('1')).toBeTruthy())
  release()
  await app.settle()
  expect(app.row('1')).toBeTruthy()
})

it('refreshes after a pending page without dropping either the old or the new rows', async () => {
  const backend = fakeBackend()
  vi.stubGlobal('EventSource', ListeningEventSource)
  listeners.length = 0
  let release!: () => void
  let arrived = false
  backend.answer = async c => {
    if (c.path !== '/messages') return
    if (c.query.get('offset') === '2') {
      await new Promise<void>(r => { release = r })
      return { messages: [mail('1')], total: 3 }
    }
    return arrived ? { messages: [mail('4'), mail('3')], total: 4 } : { messages: [mail('3'), mail('2')], total: 3 }
  }
  const app = await startApp()
  stop = app.stop
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(release).toBeTypeOf('function'))
  arrived = true
  for (const run of listeners) run()
  release()
  await app.until(() => expect(app.row('4')).toBeTruthy())
  await app.settle()
  expect(app.row('1')).toBeTruthy()
  expect(app.all('.load-more')).toHaveLength(0)
})

it('an in-flight flag change only filters pagination in its original folder', async () => {
  const backend = fakeBackend()
  let release!: () => void
  backend.answer = async c => {
    if (c.path.endsWith('/flags')) {
      await new Promise<void>(r => { release = r })
      return { success: true }
    }
    if (c.path === '/messages' && c.query.get('folder') === 'Archive') {
      return { messages: [mail(c.query.get('offset') === '1' ? '1' : '5', { folder: 'Archive' })], total: 2 }
    }
  }
  const app = await startApp()
  stop = app.stop
  app.row('1').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await app.settle()
  await app.click(app.all('.item-label').find(l => l.textContent === 'Star')!)
  await app.until(() => expect(release).toBeTypeOf('function'))
  await app.click(app.sidebar('Archive'))
  await app.click(app.all('.load-more')[0])
  const included = !!app.row('1')
  release()
  await app.settle()
  expect(included).toBe(true)
})
