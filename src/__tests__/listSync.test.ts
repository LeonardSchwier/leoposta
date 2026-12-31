import { describe, it, expect } from 'vitest'
import { appendPage, appendNextPage, createListLoads, keepOlderPages, mergeRefreshed } from '../lib/listSync'

describe('createListLoads', () => {
  it('coalesces background refreshes until the latest page attempt finishes', () => {
    const calls: string[] = []
    const loads = createListLoads(() => {})
    expect(loads.deferRefresh(() => calls.push('idle'))).toBe(false)
    const first = loads.begin({ paging: true })
    expect(loads.deferRefresh(() => calls.push('first'))).toBe(true)
    expect(loads.deferRefresh(() => calls.push('latest'))).toBe(true)
    const retry = loads.begin({ paging: true })
    first.finish()
    expect(calls).toEqual([])
    retry.finish()
    retry.finish()
    expect(calls).toEqual(['latest'])
  })

  it('drops the deferred refresh when a foreground navigation replaces the page', () => {
    const loads = createListLoads(() => {})
    const page = loads.begin({ paging: true })
    let refreshed = false
    loads.deferRefresh(() => { refreshed = true })
    const other = loads.begin({ foreground: true })
    page.finish()
    other.finish()
    expect(refreshed).toBe(false)
  })

  it('only the newest load may apply, whatever order responses arrive in', async () => {
    const loads = createListLoads(() => {})
    const list: string[] = []
    const load = (folder: string) => {
      const ticket = loads.begin()
      let respond!: () => void
      const done = new Promise<void>((r) => {
        respond = () => { if (ticket.current()) list.splice(0, list.length, folder); ticket.finish(); r() }
      })
      return { respond, done }
    }
    const a = load('A')
    const b = load('B')
    b.respond()
    a.respond()
    await Promise.all([a.done, b.done])
    expect(list).toEqual(['B'])
  })

  it('a foreground load shows Loading and the newest load to finish clears it, even when it is a search that took over', () => {
    const loading: boolean[] = []
    const loads = createListLoads((on) => { loading.push(on) })
    const folder = loads.begin({ foreground: true })
    const search = loads.begin()
    search.finish()
    folder.finish()
    expect(loading).toEqual([true, false])
  })

  it('an older load finishing late never clears the Loading of a newer foreground load', () => {
    const loading: boolean[] = []
    const loads = createListLoads((on) => { loading.push(on) })
    const first = loads.begin({ foreground: true })
    const second = loads.begin({ foreground: true })
    first.finish()
    expect(loading).toEqual([true, true])
    second.finish()
    expect(loading).toEqual([true, true, false])
  })

  it('finish is idempotent', () => {
    const loading: boolean[] = []
    const ticket = createListLoads((on) => { loading.push(on) }).begin({ foreground: true })
    ticket.finish()
    ticket.finish()
    expect(loading).toEqual([true, false])
  })
})

describe('mergeRefreshed', () => {
  it('keeps the loaded body of messages still in the list and adds new ones', () => {
    const prev = [
      { id: '1', subject: 'Old', body: 'loaded body', bodyHtml: '<p>x</p>', flags: [] as string[] },
      { id: '2', subject: 'Other', body: '', bodyHtml: '', flags: [] as string[] }
    ]
    const fresh = [
      { id: '3', subject: 'New', body: '', bodyHtml: '', flags: [] as string[] },
      { id: '1', subject: 'Old', body: '', bodyHtml: '', flags: ['\\Seen'] }
    ]
    const out = mergeRefreshed(prev, fresh)
    expect(out.map((m) => m.id)).toEqual(['3', '1'])
    expect(out[1].body).toBe('loaded body')
    expect(out[1].bodyHtml).toBe('<p>x</p>')
    expect(out[1].flags).toEqual(['\\Seen'])
    expect(out[0].body).toBe('')
  })

  it('keeps the PGP result of an opened message whose body is empty (locked key)', () => {
    const pgp = { encrypted: true, decrypted: false, error: 'pgp_locked' }
    const prev = [{ id: '1', subject: 'Secret', body: '', bodyHtml: '', pgp, flags: ['\\Seen'] }]
    const fresh: { id: string, subject: string, body: string, bodyHtml: string, flags: string[], pgp?: unknown }[] = [{ id: '1', subject: 'Secret', body: '', bodyHtml: '', flags: ['\\Seen'] }]
    expect(mergeRefreshed(prev, fresh)[0].pgp).toEqual(pgp)
  })
})

describe('paging', () => {
  const m = (id: number) => ({ id: String(id) })
  it('appendPage adds the older page without repeating a message', () => {
    expect(appendPage([m(5), m(4), m(3)], [m(3), m(2), m(1)]).map((x) => x.id)).toEqual(['5', '4', '3', '2', '1'])
  })
  it('keepOlderPages keeps loaded older pages under a refreshed newest page', () => {
    const shown = [m(10), m(9), m(8), m(7), m(6), m(5)]
    expect(keepOlderPages(shown, [m(11), m(10), m(8)], 10).map((x) => x.id)).toEqual(['11', '10', '8', '7', '6', '5'])
  })
  it('discards older pages when keeping them would exceed the refreshed total', () => {
    const shown = [m(4), m(3), m(2), m(1)]
    expect(keepOlderPages(shown, [m(5), m(4)], 4)).toEqual([m(5), m(4)])
    expect(keepOlderPages(shown, [m(1), m(2)], 3, true)).toEqual([m(1), m(2)])
  })
  it('does not fill an incomplete live page with a removed message when a new one took its place', () => {
    const shown = [m(5), m(4), m(3), m(2)]
    expect(keepOlderPages(shown, [m(6), m(5)], 5, false, 5)).toEqual([m(6), m(5)])
    expect(keepOlderPages(shown, [m(6), m(5)], 8, false, 8)).toEqual([m(6), m(5)])
    expect(keepOlderPages(shown, [m(6), m(5)], 6, false, 5)).toEqual([m(6), ...shown])
    expect(keepOlderPages(shown, [m(9), m(8)], 8, false, 5)).toEqual([m(9), m(8)])
  })
  it('retains the newer pages when refreshing an ascending list', () => {
    expect(keepOlderPages([m(1), m(2), m(3), m(4)], [m(2), m(3)], 3, true)).toEqual([m(2), m(3), m(4)])
  })
  it('uses the offline date and UID for ascending refresh even when the last arrival is backdated', () => {
    const row = (id: number, day: number) => ({ ...m(id), offlinePageDate: `2026-01-0${day}` })
    const fresh = [row(52, 1), row(49, 2)]
    const next = [row(50, 2), row(3, 3)]
    const previous = [row(1, 1), ...fresh, ...next]
    expect(keepOlderPages(previous, fresh, 4, true)).toEqual([...fresh, ...next])
  })
  it('keepOlderPages takes the refreshed list as is when it is the whole folder', () => {
    expect(keepOlderPages([m(3), m(2), m(1)], [m(3), m(1)], 2).map((x) => x.id)).toEqual(['3', '1'])
  })
})

describe('the next page of a list', () => {
  const ids = (list: { id: string }[]) => list.map((m) => m.id)

  it('keeps an outside row that is being acted on although the page contains it', () => {
    const list = [{ id: '9' }, { id: '2', outside: true }]
    expect(ids(appendNextPage(list, [{ id: '3' }, { id: '2' }], new Set(['2'])))).toEqual(['9', '2', '3'])
  })

  it('does not add a row that is being acted on', () => {
    expect(ids(appendNextPage([{ id: '9' }], [{ id: '8' }, { id: '7' }], new Set(['8'])))).toEqual(['9', '7'])
  })

  it('moves an outside row to its place in the page', () => {
    const list = [{ id: '9' }, { id: '2', outside: true }]
    expect(ids(appendNextPage(list, [{ id: '3' }, { id: '2' }], new Set()))).toEqual(['9', '3', '2'])
  })
})

it('merges an outside row into its regular page without losing the loaded body', () => {
  const prior = { id: '2', folder: 'INBOX', outside: true, body: 'Already open', bodyLoaded: true, flags: [] as string[] }
  const header = { id: '2', folder: 'INBOX', flags: ['\\Seen'], body: '' }
  const page = appendNextPage([prior], [header], new Set())
  expect(page).toEqual([{ ...header, body: prior.body, bodyLoaded: true }])
})
