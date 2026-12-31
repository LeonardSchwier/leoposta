import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { getState, setActiveAccount } from '../store'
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

it('keeps offline paging after a failed refresh and syncs once when the connection returns', async () => {
  const backend = fakeBackend()
  vi.stubGlobal('EventSource', ListeningEventSource)
  listeners.length = 0
  let state = 'offline'
  backend.answer = c => {
    if (c.path !== '/messages') return
    if (state === 'failed') throw new Error('Interrupted list refresh')
    if (state === 'online') return { messages: [mail('4'), mail('3')], total: 4 }
    return { messages: [mail('3'), mail('2')], total: 3, offline: true }
  }
  const app = await startApp()
  stop = app.stop
  const note = 'Offline — showing the copy on this computer'
  const syncs = () => backend.calls.filter(c => c.path === '/offline/sync' && c.method === 'POST')
  expect(app.target.textContent).toContain(note)
  expect(app.all('.load-more')).toHaveLength(1)
  state = 'failed'
  for (const run of listeners) run()
  await app.until(() => expect(app.all('.error-text')[0]?.textContent).toContain('Interrupted list refresh'))
  expect(app.row('3')).toBeTruthy()
  expect(app.row('2')).toBeTruthy()
  expect.soft(app.target.textContent).toContain(note)
  expect.soft(app.all('.load-more')).toHaveLength(1)
  expect(syncs()).toHaveLength(0)
  state = 'online'
  window.dispatchEvent(new Event('online'))
  await app.until(() => expect(app.row('4')).toBeTruthy())
  await app.settle()
  expect(app.target.textContent).not.toContain(note)
  expect(app.all('.error-text')).toHaveLength(0)
  expect(syncs()).toHaveLength(1)
})

it('keeps the previous offline page when reconnecting fails and retries on the next online event', async () => {
  const backend = fakeBackend()
  let attempts = 0
  backend.answer = c => {
    if (c.path !== '/messages') return
    attempts++
    if (attempts === 1) return { messages: [mail('3'), mail('2')], total: 3, offline: true }
    if (attempts === 2) throw new Error('Still disconnected')
    return { messages: [mail('4')], total: 1 }
  }
  const app = await startApp()
  stop = app.stop
  const note = 'Offline — showing the copy on this computer'
  const syncs = () => backend.calls.filter(c => c.path === '/offline/sync' && c.method === 'POST')
  expect(app.target.textContent).toContain(note)
  window.dispatchEvent(new Event('online'))
  await app.until(() => expect(app.all('.error-text')[0]?.textContent).toContain('Still disconnected'))
  expect(app.row('3')).toBeTruthy()
  expect(app.target.textContent).toContain(note)
  expect(app.all('.load-more')).toHaveLength(1)
  expect(syncs()).toHaveLength(0)
  window.dispatchEvent(new Event('online'))
  await app.until(() => expect(app.row('4')).toBeTruthy())
  await app.settle()
  expect(app.row('3')).toBeFalsy()
  expect(app.target.textContent).not.toContain(note)
  expect(app.all('.load-more')).toHaveLength(0)
  expect(app.all('.error-text')).toHaveLength(0)
  expect(syncs()).toHaveLength(1)
})

it('does not present the old inbox notice or paging controls while another folder loads', async () => {
  const backend = fakeBackend()
  let release!: () => void
  backend.answer = async c => {
    if (c.path !== '/messages') return
    if (c.query.get('folder') === 'Archive') {
      await new Promise<void>(resolve => { release = resolve })
      return { messages: [mail('5', { folder: 'Archive' })], total: 1 }
    }
    return { messages: [mail('3'), mail('2')], total: 3, offline: true }
  }
  const app = await startApp()
  stop = app.stop
  const note = 'Offline — showing the copy on this computer'
  expect(app.target.textContent).toContain(note)
  expect(app.all('.load-more')).toHaveLength(1)
  await app.click(app.sidebar('Archive'))
  await app.until(() => expect(release).toBeTypeOf('function'))
  try {
    expect(app.row('3')).toBeFalsy()
    expect(app.target.textContent).not.toContain(note)
    expect(app.all('.load-more')).toHaveLength(0)
  } finally {
    release()
  }
  await app.until(() => expect(app.row('5')).toBeTruthy())
  expect(app.target.textContent).not.toContain(note)
  expect(app.all('.load-more')).toHaveLength(0)
})

it('keeps access to the next page when a live inbox refresh fails', async () => {
  const backend = fakeBackend()
  vi.stubGlobal('EventSource', ListeningEventSource)
  listeners.length = 0
  let fail = false
  backend.answer = c => {
    if (c.path !== '/messages') return
    if (c.query.get('offset') === '2') return { messages: [mail('1')], total: 3 }
    if (fail) throw new Error('Refresh failed')
    return { messages: [mail('3'), mail('2')], total: 3 }
  }
  const app = await startApp()
  stop = app.stop
  fail = true
  for (const run of listeners) run()
  await app.until(() => expect(app.all('.error-text')[0]?.textContent).toContain('Refresh failed'))
  expect(app.all('.load-more')).toHaveLength(1)
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(app.row('1')).toBeTruthy())
  expect(app.row('3')).toBeTruthy()
  expect(app.all('.load-more')).toHaveLength(0)
  expect(backend.calls.filter(c => c.path === '/offline/sync')).toHaveLength(0)
})

it('does not request a synchronization for another account when the previous inbox was offline', async () => {
  const backend = fakeBackend()
  backend.answer = c => {
    if (c.path === '/messages') return { messages: [mail('1')], total: 3, offline: true }
  }
  const app = await startApp()
  stop = app.stop
  expect(app.target.textContent).toContain('Offline — showing the copy on this computer')
  backend.answer = c => c.path === '/messages' ? { messages: [mail('7')], total: 1 } : undefined
  setActiveAccount('a2')
  await app.until(() => expect(app.row('7')).toBeTruthy())
  await app.settle()
  expect(app.target.textContent).not.toContain('Offline — showing the copy on this computer')
  expect(backend.calls.filter(c => c.path === '/offline/sync')).toHaveLength(0)
})

it('announces a cached second page and replaces it on a live refresh', async () => {
  const backend = fakeBackend()
  vi.stubGlobal('EventSource', ListeningEventSource)
  listeners.length = 0
  backend.answer = c => {
    if (c.path !== '/messages') return
    if (c.query.get('offset') === '2') return { messages: [mail('1')], total: 3, offline: true }
    if (Number(c.query.get('limit')) > 50) return { messages: [mail('3'), mail('2'), mail('1')], total: 3, offline: true }
    return { messages: [mail('3'), mail('2')], total: 3 }
  }
  const app = await startApp()
  stop = app.stop
  const note = 'Offline — showing the copy on this computer'
  expect(app.target.textContent).not.toContain(note)
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(app.row('1')).toBeTruthy())
  expect(app.target.textContent).toContain(note)
  backend.answer = c => {
    if (c.path !== '/messages') return
    if (c.query.get('offset') === '2') return { messages: [mail('2'), mail('5')], total: 4 }
    return { messages: [mail('4'), mail('3')], total: 4 }
  }
  for (const run of listeners) run()
  await app.until(() => expect(app.row('4')).toBeTruthy())
  await app.settle()
  expect(app.target.textContent).not.toContain(note)
  expect(app.row('1')).toBeFalsy()
  expect(app.row('2')).toBeFalsy()
  expect(app.all('.load-more')).toHaveLength(1)
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(app.row('5')).toBeTruthy())
  expect(app.row('2')).toBeTruthy()
  expect(backend.calls.filter(c => c.path === '/offline/sync')).toHaveLength(1)
})

it('keeps the previous page order and offset if changing the date order fails', async () => {
  const backend = fakeBackend()
  backend.answer = c => {
    if (c.path !== '/messages') return
    if (c.query.get('order') === 'asc') throw new Error('Sort interrupted')
    if (c.query.get('offset') === '2') return { messages: [mail('3')], total: 3 }
    return { messages: [mail('1'), mail('2')], total: 3 }
  }
  const app = await startApp()
  stop = app.stop
  await app.click(app.all('.date-sort')[0])
  await app.until(() => expect(app.all('.error-text')[0]?.textContent).toContain('Sort interrupted'))
  expect(app.all('.date-sort')[0].getAttribute('aria-label')).toContain('newest first')
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(app.row('3')).toBeTruthy())
  expect(app.all('.load-more')).toHaveLength(0)
})

it('keeps an oldest-first list intact until every previously loaded page is refreshed', async () => {
  const backend = fakeBackend()
  vi.stubGlobal('EventSource', ListeningEventSource)
  listeners.length = 0
  let revising = false
  let interrupted = true
  const windows: number[][] = []
  backend.answer = c => {
    if (c.path !== '/messages') return
    const limit = Number(c.query.get('limit'))
    const offset = Number(c.query.get('offset'))
    const order = c.query.get('order')
    const messages = Array.from({ length: 205 }, (_, i) => mail(String(i + 1)))
    if (revising) {
      expect(order).toBe('asc')
      windows.push([offset, limit])
      if (offset >= 200 && interrupted) throw new Error('Later page unavailable')
      messages.splice(200, 1)
      messages.push(mail('206'))
    }
    if (!order) messages.reverse()
    return { messages: messages.slice(offset, offset + limit), total: messages.length }
  }
  const app = await startApp()
  stop = app.stop
  await app.click(app.all('.date-sort')[0])
  for (let i = 0; i < 4; i++) await app.click(app.all('.load-more')[0])
  const loaded = () => getState().messages.map(m => m.id)
  expect(loaded()).toHaveLength(205)
  expect(loaded()).toContain('201')
  revising = true
  for (const run of listeners) run()
  await app.until(() => expect(app.all('.error-text')[0]?.textContent).toContain('Later page unavailable'))
  expect(loaded()).toHaveLength(205)
  expect(loaded()).toContain('201')
  expect(loaded()).not.toContain('206')
  interrupted = false
  windows.length = 0
  for (const run of listeners) run()
  await app.until(() => expect(loaded()).toContain('206'))
  expect(loaded()).not.toContain('201')
  expect(loaded()).toHaveLength(205)
  expect(windows).toHaveLength(2)
  expect(windows.every(([offset, size]) => offset >= 0 && size > 0 && size <= 200)).toBe(true)
  expect(app.all('.error-text')).toHaveLength(0)
  expect(app.all('.load-more')).toHaveLength(0)
})

it('rechecks all loaded pages after a deletion during paging, even after an interrupted recheck', async () => {
  const backend = fakeBackend()
  const messages = Array.from({ length: 202 }, (_, i) => mail(String(202 - i)))
  const windows: number[][] = []
  let interrupted = true
  backend.answer = c => {
    if (c.path !== '/messages') return
    const limit = Number(c.query.get('limit'))
    const offset = Number(c.query.get('offset'))
    if (messages.length === 201) {
      windows.push([offset, limit])
      if (windows.length > 1 && offset === 200 && interrupted) throw new Error('Interrupted page check')
    }
    return { messages: messages.slice(offset, offset + limit), total: messages.length }
  }
  const app = await startApp()
  stop = app.stop
  const loaded = () => getState().messages.map(m => m.id).sort((a, b) => Number(b) - Number(a))
  for (let i = 0; i < 3; i++) await app.click(app.all('.load-more')[0])
  const before = messages.slice(0, 200).map(m => m.id)
  expect(loaded()).toEqual(before)
  messages.splice(199, 1)
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(app.all('.error-text')[0]?.textContent).toContain('Interrupted page check'))
  expect(loaded()).toEqual(before)
  expect(windows).toEqual([[200, 50], [0, 200], [200, 1]])
  interrupted = false
  windows.length = 0
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(loaded()).toEqual(messages.map(m => m.id)))
  expect(app.all('.error-text')).toHaveLength(0)
  expect(app.all('.load-more')).toHaveLength(0)
  expect(windows).toEqual([[200, 50], [0, 200], [200, 1]])
})
