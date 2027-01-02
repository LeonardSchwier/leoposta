import { afterEach, beforeAll, expect, it } from 'vitest'
import { getState } from '../store'
import { fakeBackend, mail, startApp, type Call } from './appHarness'

beforeAll(async () => { await import('../App.svelte') }, 60_000)

let stop = () => {}
afterEach(() => stop())

function inbox(newest: number, count: number) {
  return Array.from({ length: count }, (_, i) => mail(String(newest - i), { date: new Date(Date.UTC(2025, 0, newest - i)).toISOString() }))
}

function page(call: Call, rows: ReturnType<typeof inbox>, offline = false) {
  const offset = Number(call.query.get('offset'))
  const limit = Number(call.query.get('limit'))
  return { messages: rows.slice(offset, offset + limit), total: rows.length, offline }
}

function loaded() {
  return getState().messages.map(m => m.id).sort((a, b) => Number(b) - Number(a))
}

it('keeps a pending star and its UID when a new arrival changes the total during paging', async () => {
  const backend = fakeBackend()
  let rows = inbox(51, 51)
  let release = () => {}
  let pending = false
  backend.answer = async call => {
    if (call.path === '/messages') return page(call, rows)
    if (call.path === '/message/51/flags') {
      pending = true
      await new Promise<void>(resolve => { release = resolve })
      return { success: true }
    }
  }
  const app = await startApp()
  stop = app.stop
  try {
    await app.click(app.row('51').querySelector('.star-btn')!)
    await app.until(() => expect(pending).toBe(true))
    rows = inbox(52, 52)
    await app.click(app.all('.load-more')[0])
    await app.until(() => expect(app.row('52')).toBeTruthy())
    expect(loaded()).toEqual(rows.map(m => m.id))
    expect(app.row('51').querySelector('.star-btn')?.getAttribute('aria-pressed')).toBe('true')
  } finally {
    release()
    await app.settle()
  }
  expect(loaded()).toEqual(rows.map(m => m.id))
  expect(app.row('51').querySelector('.star-btn')?.getAttribute('aria-pressed')).toBe('true')
  expect(app.all('.load-more')).toHaveLength(0)
})

it('clears the selection and anchor when a paging recheck removes the open UID', async () => {
  const backend = fakeBackend()
  let rows = inbox(51, 51)
  backend.answer = call => {
    if (call.path === '/messages') return page(call, rows)
  }
  const app = await startApp()
  stop = app.stop
  await app.click(app.row('51'))
  await app.until(() => expect(getState().selectedMessageId).toBe('51'))
  rows = rows.slice(1)
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(loaded()).toEqual(rows.map(m => m.id)))
  expect(getState().selectedMessageId).toBeNull()
  expect(getState().selectedIds).toEqual([])
  expect(getState().selectionAnchorId).toBeNull()
})

it('replaces both pages when the cached folder has the same total but different UIDs', async () => {
  const backend = fakeBackend()
  const live = inbox(101, 100)
  const cached = inbox(100, 100)
  let offline = false
  backend.answer = call => {
    if (call.path === '/messages') return page(call, offline ? cached : live, offline)
  }
  const app = await startApp()
  stop = app.stop
  expect(loaded()).toEqual(live.slice(0, 50).map(m => m.id))
  offline = true
  await app.click(app.all('.load-more')[0])
  await app.until(() => expect(loaded()).toEqual(cached.map(m => m.id)))
  expect(app.all('.load-more')).toHaveLength(0)
  expect(app.target.textContent).toContain('Offline — showing the copy on this computer')
})

it('restores a pending star after leaving its folder and returning to an empty list', async () => {
  const backend = fakeBackend()
  let release!: () => void
  backend.answer = async call => {
    if (call.path.endsWith('/flags')) {
      await new Promise<void>(resolve => { release = resolve })
      return { success: true }
    }
    if (call.path !== '/messages') return
    const folder = call.query.get('folder') ?? 'INBOX'
    return { messages: [mail('1', { folder, subject: 'Subject 1 ' + folder })], total: 1 }
  }
  const app = await startApp()
  stop = app.stop
  const star = () => app.row('1')?.querySelector('.star-btn')?.getAttribute('aria-pressed')
  try {
    await app.click(app.row('1').querySelector('.star-btn')!)
    await app.until(() => expect(release).toBeTypeOf('function'))
    expect(star()).toBe('true')
    await app.click(app.sidebar('Archive'))
    await app.until(() => expect(app.row('1')?.textContent).toContain('Archive'))
    expect(star()).toBe('false')
    await app.click(app.sidebar('Inbox'))
    await app.until(() => expect(app.row('1')?.textContent).toContain('INBOX'))
    expect(star()).toBe('true')
  } finally { release() }
  await app.settle()
  expect(star()).toBe('true')
})

it('retains the active mail and trims a removed secondary selection after reconnecting', async () => {
  const backend = fakeBackend()
  let cached = true
  backend.answer = call => {
    if (call.path !== '/messages') return
    return cached ? { messages: inbox(4, 4), total: 4, offline: true }
      : { messages: inbox(4, 4).filter(m => m.id !== '3'), total: 3 }
  }
  const app = await startApp()
  stop = app.stop
  await app.click(app.row('3'), { ctrlKey: true })
  await app.click(app.row('4'), { ctrlKey: true })
  expect(getState().selectedIds).toEqual(['3', '4'])
  expect(getState().selectedMessageId).toBe('4')
  cached = false
  window.dispatchEvent(new Event('online'))
  await app.until(() => expect(loaded()).toEqual(['4', '2', '1']))
  expect(getState().selectedIds).toEqual(['4'])
  expect(getState().selectedMessageId).toBe('4')
  expect(getState().selectionAnchorId).toBe('4')
})
