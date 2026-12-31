import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-store-'))
const row = (uid, extra = {}) => ({ uid, flags: [], date: `2024-01-${String(uid).padStart(2, '0')}T10:00:00Z`, size: 100, subject: `s${uid}`, from: 'a@example.test', to: 'b@example.test', ...extra })

test('folders and message rows survive a reopen; files and the database are private', () => {
  const dir = tmp()
  let s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 7, uidnext: 3 })
  s.putMessages('INBOX', [row(1), row(2)])
  s.close()
  s = openStore(dir)
  assert.equal(s.getFolder('INBOX').uidvalidity, 7)
  assert.deepEqual(s.uids('INBOX'), [1, 2])
  assert.equal(fs.statSync(path.join(dir, 'store.sqlite')).mode & 0o077, 0)
  s.close()
})

test('bodies are written beside the rows, newest first, and found by search', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 4 })
  s.putMessages('INBOX', [row(1), row(2), row(3)])
  assert.deepEqual(s.missingBodies('INBOX', 2), [3, 2])
  s.saveBody('INBOX', 3, Buffer.from('Subject: x\r\n\r\nhello'), 'zebra crossing')
  assert.deepEqual(s.missingBodies('INBOX', 5), [2, 1])
  const file = s.bodyPath('INBOX', 3)
  assert.equal(fs.readFileSync(file, 'utf8'), 'Subject: x\r\n\r\nhello')
  assert.equal(fs.statSync(file).mode & 0o077, 0)
  assert.deepEqual(s.search('zebra').map((m) => m.uid), [3])
  assert.deepEqual(s.search('quagga'), [])
  s.close()
})

test('a path-like folder name never leaves the store directory', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('../../evil', { uidvalidity: 1, uidnext: 2 })
  s.putMessages('../../evil', [row(1)])
  s.saveBody('../../evil', 1, Buffer.from('x'), 'x')
  assert.ok(s.bodyPath('../../evil', 1).startsWith(path.join(dir, 'mail') + path.sep))
  s.close()
})

test('removing uids and resetting a folder delete rows, files and search text', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  s.putMessages('INBOX', [row(1), row(2)])
  s.saveBody('INBOX', 1, Buffer.from('a'), 'alpha')
  const f = s.bodyPath('INBOX', 1)
  s.removeUids('INBOX', [1])
  assert.equal(fs.existsSync(f), false)
  assert.deepEqual(s.search('alpha'), [])
  s.resetFolder('INBOX', 2)
  assert.deepEqual(s.uids('INBOX'), [])
  assert.equal(s.getFolder('INBOX').uidvalidity, 2)
  s.close()
})

test('repair re-queues rows whose file is gone and removes files without a row', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  s.putMessages('INBOX', [row(1), row(2)])
  s.saveBody('INBOX', 1, Buffer.from('a'), 'a')
  fs.rmSync(s.bodyPath('INBOX', 1))
  fs.mkdirSync(path.dirname(s.bodyPath('INBOX', 9)), { recursive: true })
  fs.writeFileSync(s.bodyPath('INBOX', 9), 'orphan')
  const r = s.repair()
  assert.deepEqual(r, { requeued: 1, orphans: 1 })
  assert.deepEqual(s.missingBodies('INBOX', 5), [2, 1])
  assert.equal(fs.existsSync(s.bodyPath('INBOX', 9)), false)
  s.close()
})

test('counts report copied and total per account', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  s.putMessages('INBOX', [row(1, { size: 10 }), row(2, { size: 20 })])
  s.saveBody('INBOX', 1, Buffer.from('abc'), 'abc')
  assert.deepEqual(s.counts(), { folders: 1, messages: 2, bodies: 1, bytes: 3 })
  s.close()
})

const entry = (uid, extra = {}) => ({ id: String(uid), threadId: String(uid), from: 'Erika', fromAddress: 'erika@example.test', to: ['b@example.test'], cc: [], bcc: [], subject: `s${uid}`, body: '', bodyHtml: '', snippet: '', date: `2024-01-${String(uid).padStart(2, '0')}T10:00:00.000Z`, flags: [], hasAttachment: false, attachmentCount: 0, attachments: [], folder: 'INBOX', headers: {}, ...extra })

test('the list comes back as the UI reads it: newest first, paged, with unread count and total', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 6 })
  s.putMessages('INBOX', [1, 2, 3, 4, 5].map((u) => row(u, { entry: entry(u), flags: u === 5 ? ['\\Seen'] : [] })))
  const page = s.listMessages('INBOX', 2, 0)
  assert.equal(s.listMessages('INBOX', 2, 0, true).messages[0].offlinePageDate, row(1).date)
  assert.deepEqual(s.listMessages('INBOX', 2, 0, true).messages.map((m) => m.id), ['1', '2'])
  assert.deepEqual(page.messages.map((m) => m.id), ['5', '4'])
  assert.equal(page.total, 5)
  assert.equal(page.unreadCount, 4)
  assert.deepEqual(s.listMessages('INBOX', 2, 2).messages.map((m) => m.id), ['3', '2'])
  assert.deepEqual(s.listMessages('INBOX', 2, 4).messages.map((m) => m.id), ['1'])
  assert.deepEqual(page.messages[0].flags, ['\\Seen'])
  s.close()
})

test('flag changes show in the entry, and a saved body fills the snippet', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 })
  s.putMessages('INBOX', [row(1, { entry: entry(1) })])
  s.setFlags('INBOX', 1, ['\\Seen', '\\Flagged'])
  s.saveBody('INBOX', 1, Buffer.from('x'), 'text', 'a short preview')
  const m = s.entry('INBOX', 1)
  assert.deepEqual(m.flags, ['\\Seen', '\\Flagged'])
  assert.equal(m.snippet, 'a short preview')
  assert.equal(s.entry('INBOX', 99), null)
  s.close()
})

test('folder entries carry counts from the copy', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3, delimiter: '/' })
  s.setFolder('Sent', { uidvalidity: 1, uidnext: 2, delimiter: '/', specialUse: '\\Sent' })
  s.putMessages('INBOX', [row(1, { entry: entry(1) }), row(2, { entry: entry(2), flags: ['\\Seen'] })])
  const list = s.folderList()
  assert.deepEqual(list.map((f) => [f.path, f.messages, f.unseen, f.specialUse || null]), [['INBOX', 2, 1, null], ['Sent', 0, 0, '\\Sent']])
  s.close()
})

test('search finds a message by subject or sender before its body is copied, and by body after', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 4 })
  s.setFolder('Sent', { uidvalidity: 1, uidnext: 2 })
  s.putMessages('INBOX', [row(1, { subject: 'Quarterly numbers', from: 'Erika Muster <erika@example.test>', entry: entry(1, { subject: 'Quarterly numbers' }) }), row(2, { entry: entry(2) })])
  s.putMessages('Sent', [row(1, { subject: 'Quarterly plan', entry: entry(1, { subject: 'Quarterly plan', folder: 'Sent' }) })])
  assert.deepEqual(s.searchEntries('INBOX', 'quarter', 10).map((m) => m.id), ['1'])
  assert.deepEqual(s.searchEntries('INBOX', 'erika', 10).map((m) => m.id), ['1'])
  assert.deepEqual(s.searchEntries('INBOX', 'zebra', 10), [])
  s.saveBody('INBOX', 2, Buffer.from('x'), 'a zebra crossing', 'p')
  assert.deepEqual(s.searchEntries('INBOX', 'zebra', 10).map((m) => m.id), ['2'])
  assert.deepEqual(s.searchEntries('Sent', 'quarterly', 10).map((m) => m.id), ['1'])
  assert.equal(s.searchEntries('INBOX', '"; DROP TABLE messages; --', 10).length, 0)
  s.close()
})

test('after a repair a message whose file is gone can still be found by subject', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 })
  s.putMessages('INBOX', [row(1, { subject: 'Findable subject', entry: entry(1, { subject: 'Findable subject' }) })])
  s.saveBody('INBOX', 1, Buffer.from('a'), 'zebra')
  fs.rmSync(s.bodyPath('INBOX', 1))
  s.repair()
  assert.deepEqual(s.searchEntries('INBOX', 'findable', 10).map((m) => m.id), ['1'])
  assert.deepEqual(s.searchEntries('INBOX', 'zebra', 10), [])
  s.close()
})

test('queued changes keep their order, survive a reopen and can be completed or failed', () => {
  const dir = tmp()
  let s = openStore(dir)
  const a = s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  const b = s.enqueue({ kind: 'move', folder: 'INBOX', uid: 2, payload: { to: 'Archive' } })
  const c = s.enqueue({ kind: 'delete', folder: 'INBOX', uid: 3, payload: {} })
  s.close()
  s = openStore(dir)
  assert.deepEqual(s.pending().map((o) => [o.id, o.kind, o.uid]), [[a, 'flags', 1], [b, 'move', 2], [c, 'delete', 3]])
  assert.deepEqual(s.pending()[0].payload, { add: ['\\Seen'], remove: [] })
  s.completeOp(a)
  s.failOp(b, 'The message is no longer on the server')
  assert.deepEqual(s.pending().map((o) => o.id), [c])
  assert.deepEqual(s.failedOps().map((o) => [o.kind, o.error]), [['move', 'The message is no longer on the server']])
  assert.deepEqual(s.outboxCounts(), { pending: 1, failed: 1 })
  s.noteAttempt(c, 'connection lost')
  assert.equal(s.pending()[0].attempts, 1)
  assert.equal(s.pending()[0].lastError, 'connection lost')
  s.close()
})

test('a flag change applies to the copy at once; a move or delete takes the message out of its folder', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 4 })
  s.putMessages('INBOX', [1, 2, 3].map((u) => row(u, { entry: entry(u) })))
  s.saveBody('INBOX', 2, Buffer.from('x'), 'text')
  const file = s.bodyPath('INBOX', 2)
  assert.deepEqual(s.applyFlags('INBOX', 1, ['\\Seen', '\\Flagged'], []), ['\\Seen', '\\Flagged'])
  assert.deepEqual(s.applyFlags('INBOX', 1, [], ['\\Flagged']), ['\\Seen'])
  assert.deepEqual(s.entry('INBOX', 1).flags, ['\\Seen'])
  assert.equal(s.applyFlags('INBOX', 99, ['\\Seen'], []), null)
  s.removeUids('INBOX', [2])
  assert.deepEqual(s.uids('INBOX'), [1, 3])
  assert.equal(fs.existsSync(file), false)
  s.close()
})

test('a queued change remembers the UIDVALIDITY it was made under', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 7, uidnext: 2 })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  s.resetFolder('INBOX', 8)
  assert.equal(s.pending().length, 1)
  assert.equal(s.pending()[0].uidvalidity, 7)
  s.close()
})

test('transactions nest: a change applied inside one that also removes messages commits or rolls back as a whole', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  s.putMessages('INBOX', [row(1, { entry: entry(1) }), row(2, { entry: entry(2) })])
  s.transaction(() => { s.removeUids('INBOX', [1]); s.enqueue({ kind: 'delete', folder: 'INBOX', uid: 1 }) })
  assert.deepEqual(s.uids('INBOX'), [2])
  assert.equal(s.pending().length, 1)
  assert.throws(() => s.transaction(() => { s.removeUids('INBOX', [2]); throw new Error('boom') }), /boom/)
  assert.deepEqual(s.uids('INBOX'), [2])
  s.close()
})

test('collections and their objects are kept per kind; replacing the collections drops the objects of removed ones', () => {
  const s = openStore(tmp())
  s.setCollections('calendar', [{ href: '/dav/cal/work/', name: 'Work' }, { href: '/dav/cal/home/', name: 'Home' }])
  s.upsertObjects('calendar', '/dav/cal/work/', [
    { href: '/dav/cal/work/a.ics', etag: 'e1', uid: 'a', data: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' },
    { href: '/dav/cal/work/b.ics', etag: 'e2', uid: 'b', data: 'x' },
  ])
  s.upsertObjects('calendar', '/dav/cal/home/', [{ href: '/dav/cal/home/c.ics', etag: 'e3', uid: 'c', data: 'y' }])
  s.setCollections('card', [{ href: '/dav/card/main/', name: 'Contacts' }])
  s.upsertObjects('card', '/dav/card/main/', [{ href: '/dav/card/main/p.vcf', etag: 'v1', uid: 'p', data: 'BEGIN:VCARD' }])
  assert.deepEqual(s.collections('calendar').map((c) => [c.href, c.name]), [['/dav/cal/home/', 'Home'], ['/dav/cal/work/', 'Work']])
  assert.deepEqual(s.davObjects('calendar', '/dav/cal/work/').map((o) => o.href).sort(), ['/dav/cal/work/a.ics', '/dav/cal/work/b.ics'])
  assert.deepEqual([...s.objectEtags('calendar', '/dav/cal/work/')], [['/dav/cal/work/a.ics', 'e1'], ['/dav/cal/work/b.ics', 'e2']])
  s.upsertObjects('calendar', '/dav/cal/work/', [{ href: '/dav/cal/work/a.ics', etag: 'e9', uid: 'a', data: 'changed' }])
  assert.equal(s.davObjects('calendar', '/dav/cal/work/').find((o) => o.href.endsWith('a.ics')).data, 'changed')
  s.removeObjects('calendar', ['/dav/cal/work/b.ics'])
  assert.equal(s.davObjects('calendar', '/dav/cal/work/').length, 1)
  s.setCollections('calendar', [{ href: '/dav/cal/work/', name: 'Work renamed' }])
  assert.deepEqual(s.collections('calendar').map((c) => c.name), ['Work renamed'])
  assert.equal(s.davObjects('calendar', '/dav/cal/home/').length, 0)
  assert.equal(s.davObjects('card', '/dav/card/main/').length, 1)
  assert.deepEqual(s.davCounts(), { calendars: 1, events: 1, books: 1, contacts: 1 })
  s.close()
})

test('failed changes can be dismissed without touching the ones still waiting', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  const a = s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 2, payload: { add: ['\\Seen'], remove: [] } })
  s.failOp(a, 'gone')
  assert.equal(s.dismissFailed(), 1)
  assert.deepEqual(s.outboxCounts(), { pending: 1, failed: 0 })
  assert.equal(s.dismissFailed(), 0)
  s.close()
})

test('a damaged database is moved aside and rebuilt; changes that were waiting survive', () => {
  const dir = tmp()
  let s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  s.close()
  const file = path.join(dir, 'store.sqlite')
  const bytes = fs.readFileSync(file)
  fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, 4096), Buffer.alloc(8192, 0xff), bytes.subarray(12288)]))
  s = openStore(dir)
  assert.deepEqual(s.uids('INBOX'), [])
  assert.deepEqual(s.pending().map((o) => [o.kind, o.uid, o.payload]), [['flags', 1, { add: ['\\Seen'], remove: [] }]])
  assert.equal(s.recovered(), true)
  assert.equal(fs.readdirSync(dir).filter((f) => /^store\.sqlite\.corrupt-[^.]*$/.test(f)).length, 1)
  s.close()
})

test('a file that is not a database at all is replaced the same way', () => {
  const dir = tmp()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'store.sqlite'), 'this is not sqlite')
  const s = openStore(dir)
  assert.equal(s.recovered(), true)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 })
  assert.equal(s.getFolder('INBOX').uidvalidity, 1)
  assert.equal(fs.statSync(path.join(dir, 'store.sqlite')).mode & 0o077, 0)
  s.close()
})

test('a healthy database is left alone', () => {
  const s = openStore(tmp())
  assert.equal(s.recovered(), false)
  s.close()
})

test('usage breaks the copy down per folder and per area, and counts messages over the limit', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1 })
  s.setFolder('Archive', { uidvalidity: 1 })
  s.putMessages('INBOX', [row(1, { size: 1000 }), row(2, { size: 5000 })])
  s.putMessages('Archive', [row(1, { size: 300 })])
  s.saveBody('INBOX', 1, Buffer.from('x'.repeat(40)), 'x', 'x')
  s.setCollections('calendar', [{ href: '/c/', name: 'c' }])
  s.upsertObjects('calendar', '/c/', [{ href: '/c/1.ics', etag: 'e', uid: 'u', data: 'é'.repeat(10) }])
  const u = s.usage(2000)
  assert.equal(u.mail, 40)
  assert.equal(u.dav, 20)
  assert.ok(u.index > 0)
  assert.equal(u.total, u.mail + u.index + u.dav)
  assert.equal(u.estimate, 6300)
  assert.equal(u.tooLarge, 1)
  assert.deepEqual(u.folders, [
    { path: 'Archive', messages: 1, bodies: 0, bytes: 0, tooLarge: 0 },
    { path: 'INBOX', messages: 2, bodies: 1, bytes: 40, tooLarge: 1 },
  ])
  s.close()
})

test('the integrity check, which reads the whole database, can be skipped for short reads', (t) => {
  const dir = tmp()
  openStore(dir).close()
  const prepare = t.mock.method(DatabaseSync.prototype, 'prepare')
  const checks = () => prepare.mock.calls.filter((c) => String(c.arguments[0]).includes('quick_check')).length
  openStore(dir, { check: false }).close()
  assert.equal(checks(), 0)
  openStore(dir).close()
  assert.equal(checks(), 1)
})

test('sizes are kept in the database, so counting does not read every file; an older copy is filled in once', (t) => {
  const dir = tmp()
  let s = openStore(dir)
  s.setFolder('INBOX', {})
  s.putMessages('INBOX', [{ uid: 1 }, { uid: 2 }])
  s.saveBody('INBOX', 1, Buffer.from('abc'))
  s.saveBody('INBOX', 2, Buffer.from('hello'))
  s.close()
  const db = new DatabaseSync(path.join(dir, 'store.sqlite'))
  db.exec('ALTER TABLE messages DROP COLUMN raw_bytes')
  db.close()
  s = openStore(dir)
  const stat = t.mock.method(fs, 'statSync')
  const filesRead = () => stat.mock.calls.filter((c) => String(c.arguments[0]).endsWith('.eml')).length
  assert.equal(s.counts().bytes, 8)
  assert.equal(filesRead(), 2)
  assert.equal(s.counts().bytes, 8)
  assert.equal(s.usage(1000).mail, 8)
  assert.equal(filesRead(), 2)
  s.close()
})

test('a renamed folder takes its bodies along, so a new folder with the old name cannot overwrite them', () => {
  const s = openStore(tmp())
  s.setFolder('Old', {})
  s.putMessages('Old', [{ uid: 1 }])
  s.saveBody('Old', 1, Buffer.from('first'))
  s.renameFolderTree('Old', 'New', '/')
  s.setFolder('Old', {})
  s.putMessages('Old', [{ uid: 1 }])
  s.saveBody('Old', 1, Buffer.from('second'))
  assert.equal(fs.readFileSync(s.message('New', 1).raw_path, 'utf8'), 'first')
  s.removeUids('Old', [1])
  assert.equal(fs.existsSync(s.message('New', 1).raw_path), true)
  assert.equal(s.counts().bytes, 5)
  s.close()
})

test('DAV data in SQLite is counted once in disk usage', () => {
  const dir = tmp()
  const store = openStore(dir)
  store.setCollections('task', [{ href: '/tasks/', name: 'Tasks' }])
  store.upsertObjects('task', '/tasks/', [{ href: '/tasks/1.ics', etag: 'a', uid: 'a', data: 'Notes'.repeat(5000) }])
  const usage = store.usage(1000)
  const bytes = fs.readdirSync(dir).filter(name => name.startsWith('store.sqlite')).reduce((n, name) => n + fs.statSync(path.join(dir, name)).size, 0)
  assert.equal(usage.total, bytes)
  store.close()
})

test('old absolute task URLs become paths when reopening, keeping any pending local edit', () => {
  const dir = tmp()
  let s = openStore(dir)
  const list = '/dav/list/'
  const before = 'https://dav.example.test' + list
  s.setCollections('task', [{ href: before, name: 'Chores' }, { href: list, name: 'Current' }])
  s.upsertObjects('task', before, [
    { href: before + 'a.ics', uid: 'a', data: 'old', etag: 'a1' },
    { href: before + 'b.ics', uid: 'b', data: 'server', etag: 'b1' },
  ])
  s.upsertObjects('task', list, [{ href: list + 'b.ics', uid: 'b', data: 'mine', etag: 'b1' }])
  s.enqueue({ kind: 'dav-put', folder: list, uid: 0, payload: { type: 'task', href: list + 'b.ics', data: 'mine' } })
  s.close()
  s = openStore(dir)
  try {
    assert.deepEqual(s.collections('task').map((c) => [c.href, c.name]), [[list, 'Current']])
    assert.deepEqual(s.davObjects('task', list).map((o) => [o.href, o.data]), [[list + 'a.ics', 'old'], [list + 'b.ics', 'mine']])
    assert.equal(s.pending()[0].payload.data, 'mine')
  } finally {
    s.close()
  }
})

test('legacy calendar copies keep the original data and pending operation but cannot certify a stripped validator', () => {
  const dir = tmp()
  const store = openStore(dir)
  const payload = { type: 'calendar', href: '/cal/a.ics', etag: 'old', data: 'Saved locally' }
  store.enqueue({ kind: 'dav-put', folder: '/cal/', uid: 0, payload })
  store.close()
  const legacy = new DatabaseSync(path.join(dir, 'store.sqlite'))
  if (legacy.prepare('PRAGMA table_info(dav_objects)').all().some((c) => c.name === 'verified')) legacy.exec('ALTER TABLE dav_objects DROP COLUMN verified')
  legacy.prepare('INSERT INTO dav_objects VALUES (?, ?, ?, ?, ?, ?)').run('calendar', '/cal/', '/cal/a.ics', 'old', 'a', 'Saved locally')
  legacy.close()
  const reopened = openStore(dir)
  try {
    assert.deepEqual(reopened.pending().map((op) => op.payload), [payload])
    const [copy] = reopened.davObjects('calendar', '/cal/')
    assert.deepEqual([copy.data, copy.etag, copy.verified], ['Saved locally', 'old', 0])
  } finally {
    reopened.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
