import { describe, it, expect } from 'vitest'
import { headerLine, bytesLabel, parseStatusEvents, accountLines, storageLines, type OfflineStatus, type OfflineAccount } from '../lib/offlineStatus'

const dav = { state: 'idle', calendars: 0, events: 0, books: 0, contacts: 0, failed: [], error: '' }
const account = (extra: Partial<OfflineAccount> = {}): OfflineAccount => ({
  email: 'erika@example.test', state: 'idle', paused: '', folders: 3, messages: 100, bodies: 100, bytes: 5_000_000, usage: { mail: 5_000_000, index: 1_048_576, dav: 0, total: 6_048_576, estimate: 5_000_000, tooLarge: 0, folders: [] }, messageLimit: 104_857_600, failed: [], done: true, lastRun: '2026-12-11T10:00:00.000Z', error: '',
  dav, changes: { pending: 0, failed: 0, failedList: [] }, ...extra,
})
const status = (...accounts: OfflineAccount[]): OfflineStatus => ({ accounts })

describe('headerLine', () => {
  it('is empty when everything is copied and nothing waits', () => {
    expect(headerLine(status(account()))).toBe('')
    expect(headerLine(null)).toBe('')
    expect(headerLine(status())).toBe('')
  })

  it('says how far the copy is while it runs, with thousands separators', () => {
    expect(headerLine(status(account({ state: 'syncing', done: false, messages: 81_200, bodies: 12_400 })))).toBe('Copying mail: 12,400 of 81,200')
    expect(headerLine(status(account({ state: 'syncing', done: false, messages: 0, bodies: 0 })))).toBe('Copying mail…')
  })

  it('mentions calendars and contacts while they are copied', () => {
    expect(headerLine(status(account({ dav: { ...dav, state: 'syncing' } })))).toBe('Copying calendars and contacts…')
  })

  it('counts changes that wait, then changes that failed, in singular and plural', () => {
    expect(headerLine(status(account({ changes: { pending: 1, failed: 0, failedList: [] } })))).toBe('1 change waits for the server')
    expect(headerLine(status(account({ changes: { pending: 3, failed: 0, failedList: [] } })))).toBe('3 changes wait for the server')
    expect(headerLine(status(account({ changes: { pending: 0, failed: 2, failedList: [] } })))).toBe('2 changes could not be sent')
    expect(headerLine(status(account({ changes: { pending: 0, failed: 1, failedList: [] } })))).toBe('1 change could not be sent')
  })

  it('sums over accounts and prefers the running copy', () => {
    const a = account({ changes: { pending: 2, failed: 0, failedList: [] } })
    const b = account({ email: 'max@example.test', changes: { pending: 1, failed: 0, failedList: [] } })
    expect(headerLine(status(a, b))).toBe('3 changes wait for the server')
    expect(headerLine(status(a, account({ state: 'syncing', done: false, messages: 10, bodies: 4 })))).toBe('Copying mail: 4 of 10')
  })
})

describe('a copy that is paused for lack of disk space', () => {
  it('is named in the header and on the account line, and beats a running copy', () => {
    const paused = account({ state: 'idle', done: false, paused: 'low-disk', messages: 500, bodies: 120 })
    expect(headerLine(status(paused))).toBe('Copy paused: not enough free disk space')
    expect(accountLines(paused).mail).toBe('Paused: not enough free disk space. 120 of 500 messages copied (4.8 MB)')
    expect(headerLine(status(account({ changes: { pending: 2, failed: 0, failedList: [] } }), paused))).toBe('Copy paused: not enough free disk space')
  })
})

describe('bytesLabel', () => {
  it('uses the largest sensible unit', () => {
    expect(bytesLabel(0)).toBe('0 B')
    expect(bytesLabel(900)).toBe('900 B')
    expect(bytesLabel(1536)).toBe('1.5 KB')
    expect(bytesLabel(5_000_000)).toBe('4.8 MB')
    expect(bytesLabel(3 * 1024 ** 3)).toBe('3.0 GB')
  })
})

describe('parseStatusEvents', () => {
  const event = (s: OfflineStatus) => `data: ${JSON.stringify(s)}\n\n`

  it('returns every complete event and keeps the unfinished rest', () => {
    const a = status(account())
    const b = status(account({ state: 'syncing' }))
    const text = event(a) + event(b) + 'data: {"acc'
    const r = parseStatusEvents(text)
    expect(r.statuses).toEqual([a, b])
    expect(r.rest).toBe('data: {"acc')
  })

  it('skips comments and events that are not valid status JSON', () => {
    const a = status(account())
    expect(parseStatusEvents(`: ping\n\ndata: not json\n\n${event(a)}`).statuses).toEqual([a])
    expect(parseStatusEvents('data: {"nope":1}\n\n').statuses).toEqual([])
  })
})

describe('accountLines', () => {
  it('describes mail, calendars and contacts, and what waits', () => {
    const lines = accountLines(account({ messages: 1200, bodies: 1200, dav: { ...dav, calendars: 2, events: 340, books: 1, contacts: 57 } }))
    expect(lines.mail).toBe('1,200 messages in 3 folders, all copied (4.8 MB)')
    expect(lines.dav).toBe('2 calendars with 340 events, 1 address book with 57 contacts')
  })

  it('says it is copying, with progress, and what went wrong', () => {
    expect(accountLines(account({ state: 'syncing', done: false, messages: 50, bodies: 20 })).mail).toBe('Copying: 20 of 50 messages in 3 folders (4.8 MB so far)')
    expect(accountLines(account({ state: 'error', error: 'connect ECONNREFUSED' })).mail).toContain('connect ECONNREFUSED')
    expect(accountLines(account({ state: 'waiting', messages: 0, bodies: 0, folders: 0, bytes: 0, done: false })).mail).toBe('Not copied yet')
  })

  it('reports folders that could not be copied', () => {
    const lines = accountLines(account({ failed: [{ folder: 'Shared/Team', error: 'no access' }] }))
    expect(lines.problems).toEqual(['Shared/Team: no access'])
  })

  it('says calendars and contacts are off when no CalDAV/CardDAV server is set up', () => {
    expect(accountLines(account({ dav: { ...dav, state: 'off' } })).dav).toBe('No CalDAV/CardDAV server set up')
  })
})

describe('a copy the user paused', () => {
  it('says so on the account line and does not raise the disk-space header', () => {
    const paused = account({ state: 'idle', done: false, paused: 'user', messages: 500, bodies: 120 })
    expect(accountLines(paused).mail).toBe('Paused: 120 of 500 messages copied (4.8 MB)')
    expect(accountLines(account({ paused: 'user', messages: 0, folders: 0, bodies: 0 })).mail).toBe('Paused. Nothing is copied while it is paused')
    expect(headerLine(status(paused))).toBe('')
  })
})

describe('storageLines', () => {
  it('shows the total with its areas and no estimate once everything is copied', () => {
    const l = storageLines(account())
    expect(l.used).toBe('5.8 MB (mail 4.8 MB, search index and lists 1.0 MB, calendars and contacts 0 B)')
    expect(l.estimate).toBe('')
    expect(l.tooLarge).toBe('')
  })
  it('shows the estimate while the copy is incomplete and says nothing yet before the first copy', () => {
    const u = { mail: 0, index: 0, dav: 0, total: 0, estimate: 0, tooLarge: 0, folders: [] }
    expect(storageLines(account({ usage: u, bodies: 0, done: false })).used).toBe('Nothing copied yet')
    const half = storageLines(account({ bodies: 50, done: false }))
    expect(half.estimate).toBe('The mailbox on the server is about 4.8 MB; the copy needs about that much disk space')
  })
  it('names messages over the limit in singular and plural', () => {
    const u = { mail: 1, index: 1, dav: 0, total: 2, estimate: 9, tooLarge: 1, folders: [] }
    expect(storageLines(account({ usage: u })).tooLarge).toBe('1 message over 100.0 MB is kept without its body; it can be read while online')
    expect(storageLines(account({ usage: { ...u, tooLarge: 2 } })).tooLarge).toBe('2 messages over 100.0 MB are kept without their body; they can be read while online')
  })
})
