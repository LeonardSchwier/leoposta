import { test } from 'node:test'
import assert from 'node:assert/strict'
import { snoozeMessage, wakeRecord, createSnoozer, SnoozeError } from './snooze.js'

function mailServer(folders) {
  let next = 100
  const boxes = new Map(Object.entries(folders).map(([path, msgs]) => [path, new Map(msgs.map((m) => [m.uid, { flags: new Set(['\\Seen']), ...m }]))]))
  let open = null
  const client = {
    refuseMove: false,
    capabilities: new Set(['MOVE']),
    validity: 1n,
    get mailbox() { return { path: open, uidValidity: client.validity } },
    async list() { return [...boxes.keys()].map((path) => ({ path, delimiter: '/', flags: new Set() })) },
    async mailboxCreate(path) { boxes.set(path, new Map()); return { path } },
    async getMailboxLock(path) { if (!boxes.has(path)) throw new Error(`no mailbox ${path}`); open = path; return { path, release() {} } },
    async fetchOne(uid) { const m = boxes.get(open).get(Number(uid)); return m ? { uid: m.uid, envelope: { messageId: m.messageId, subject: m.subject } } : false },
    async search({ header }) { return [...boxes.get(open).values()].filter((m) => m.messageId?.includes(header['message-id'])).map((m) => m.uid) },
    async messageFlagsRemove(uid, flags) { for (const f of flags) boxes.get(open).get(Number(uid)).flags.delete(f); return true },
    async messageMove(uid, to) {
      if (client.refuseMove) return false
      const m = boxes.get(open).get(Number(uid))
      boxes.get(open).delete(m.uid)
      const moved = { ...m, uid: next++ }
      boxes.get(to).set(moved.uid, moved)
      return { uidMap: new Map([[m.uid, moved.uid]]) }
    },
  }
  const renumber = (path) => boxes.set(path, new Map([...boxes.get(path).values()].map((m) => { const uid = next++; return [uid, { ...m, uid }] })))
  return { client, renumber, in: (path) => [...(boxes.get(path)?.values() ?? [])] }
}

const mail = (uid, messageId = `<m${uid}@example.test>`) => ({ uid, messageId, subject: `Subject ${uid}` })
const NOW = Date.UTC(2026, 0, 10, 12)

function book() {
  const records = []
  return {
    records,
    waiting: () => records.filter((r) => r.wokenAt === undefined),
    remember: (r) => { records.push(r) },
    update: (id, patch) => { Object.assign(records.find((r) => r.id === id), patch) },
  }
}

const ACCOUNT = { id: 'a', email: 'erika@example.test' }
const snooze = (s, b, folder, uid, until = NOW) => snoozeMessage(s.client, { folder, uid, until, account: ACCOUNT, book: b })

test('snoozing records the message before it moves, and creates the folder', async () => {
  const s = mailServer({ INBOX: [mail(1)] })
  const b = book()
  let seenAtMove = 0
  const move = s.client.messageMove
  s.client.messageMove = async (...a) => { seenAtMove = b.records.length; return move(...a) }
  const { record, moved } = await snooze(s, b, 'INBOX', 1, NOW + 1000)
  assert.equal(seenAtMove, 1)
  assert.equal(moved, true)
  assert.equal(s.in('Snoozed').length, 1)
  assert.deepEqual({ ...record, id: 'x' }, { id: 'x', accountId: 'a', accountEmail: ACCOUNT.email, messageId: '<m1@example.test>', subject: 'Subject 1', folder: 'INBOX', until: NOW + 1000 })
})

test('a move that reports failure keeps the record, because the server may have moved it anyway', async () => {
  const s = mailServer({ INBOX: [mail(1)] })
  const b = book()
  s.client.refuseMove = true
  await assert.rejects(snooze(s, b, 'INBOX', 1))
  assert.equal(b.records.length, 1)
})

test('a message without a Message-ID stays where it is', async () => {
  const s = mailServer({ INBOX: [mail(2, '')] })
  const b = book()
  await assert.rejects(snooze(s, b, 'INBOX', 2), SnoozeError)
  assert.equal(b.records.length, 0)
  assert.equal(s.in('INBOX').length, 1)
})

test('only a message already in Snoozed gets a new time; a second copy elsewhere is moved too', async () => {
  const s = mailServer({ INBOX: [mail(1, '<a@example.test>')], Sent: [mail(2, '<a@example.test>')] })
  const b = book()
  await snooze(s, b, 'INBOX', 1, NOW)
  assert.equal((await snooze(s, b, 'Sent', 2, NOW)).moved, true)
  assert.equal(s.in('Snoozed').length, 2)
  const again = await snooze(s, b, 'Snoozed', s.in('Snoozed')[0].uid, NOW + 5)
  assert.equal(again.moved, false)
  assert.equal(b.records[0].until, NOW + 5)
})

test('a message put into Snoozed by hand can be given a time and wakes into the inbox', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1)] })
  const { record, moved } = await snooze(s, book(), 'Snoozed', 1)
  assert.deepEqual([record.folder, moved], ['INBOX', false])
})

test('waking puts one message back, unread, or into the inbox when its folder is gone', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1, '<a@example.test>'), mail(2, '<aa@example.test>'), mail(3, '<b@example.test>'), mail(4, '<b@example.test>')], Work: [] })
  assert.equal(await wakeRecord(s.client, { messageId: '<a@example.test>', folder: 'Work' }), 'woken')
  assert.deepEqual(s.in('Work').map((m) => [m.messageId, m.flags.has('\\Seen')]), [['<a@example.test>', false]])
  assert.equal(await wakeRecord(s.client, { messageId: '<b@example.test>', folder: 'Gone' }), 'woken')
  assert.equal(s.in('INBOX').length, 1)
  assert.equal(await wakeRecord(s.client, { messageId: '<nowhere@example.test>', folder: 'INBOX' }), 'gone')
  assert.equal(s.in('Snoozed').length, 2)
})

test('a refused search or flag change is an error, not a missing message', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1, '<a@example.test>')] })
  const rec = { messageId: '<a@example.test>', folder: 'INBOX' }
  const search = s.client.search
  s.client.search = async () => false
  await assert.rejects(wakeRecord(s.client, rec), /refused to search/)
  s.client.search = search
  s.client.messageFlagsRemove = async () => false
  await assert.rejects(wakeRecord(s.client, rec), /unread/)
  assert.equal(s.in('Snoozed').length, 1)
})

const record = (over) => ({ id: 'r', accountId: 'a', messageId: '<a@example.test>', folder: 'INBOX', until: NOW, ...over })

function snoozer(records, server, { locked = false, accounts = [ACCOUNT], run: runner } = {}) {
  const store = { records }
  const calls = { run: 0 }
  const api = createSnoozer({
    records: () => store.records,
    replace: (next) => { store.records = next },
    accounts: () => accounts,
    isLocked: () => locked,
    run: (acct, fn) => { calls.run++; return runner ? runner(acct, fn) : fn(server.client) },
    log: () => {},
  })
  return { store, api, calls }
}

test('only due records wake; a woken one is remembered for thirty days, then dropped', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1, '<a@example.test>'), mail(2, '<b@example.test>')] })
  const sn = snoozer([record(), record({ id: 'later', messageId: '<b@example.test>', until: NOW + 1 })], s)
  await sn.api.tick(NOW)
  assert.equal(s.in('INBOX').length, 1)
  assert.deepEqual(sn.store.records.map((r) => [r.id, r.wokenAt]), [['r', NOW], ['later', undefined]])
  await sn.api.tick(NOW + 31 * 86_400_000)
  assert.deepEqual(sn.store.records.map((r) => r.id), ['later'])
})

test('a refusing server is tried a limited number of times', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1, '<a@example.test>')] })
  s.client.refuseMove = true
  const sn = snoozer([record()], s)
  for (let i = 0; i < 20; i++) await sn.api.tick(NOW + i * 600_000)
  assert.equal(sn.calls.run, 5)
  assert.equal(sn.store.records.length, 1)
})

test('an unreachable server is asked once per account and again later, without giving up', async () => {
  const sn = snoozer([record(), record({ id: 'two' })], null, { run: async () => { throw new Error('down') } })
  await sn.api.tick(NOW)
  await sn.api.tick(NOW + 30_000)
  assert.equal(sn.calls.run, 1)
  for (let i = 1; i < 10; i++) await sn.api.tick(NOW + i * 600_000)
  assert.equal(sn.calls.run, 10)
})

test('a locked account and a removed one keep the record; a re-added one is matched by address', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1, '<a@example.test>')] })
  const rec = record({ accountEmail: ACCOUNT.email })
  for (const options of [{ locked: true }, { accounts: [] }]) {
    const sn = snoozer([rec], s, options)
    await sn.api.tick(NOW)
    assert.equal(sn.store.records.length, 1)
    assert.equal(s.in('Snoozed').length, 1)
  }
  const again = snoozer([rec], s, { accounts: [{ id: 'new', email: 'ERIKA@example.test' }] })
  await again.api.tick(NOW)
  assert.equal(s.in('INBOX').length, 1)
})

test('wake says what happened, and a time changed while queued is respected', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1, '<a@example.test>')] })
  let sn = null
  sn = snoozer([record()], s, { run: async (_a, fn) => { sn.api.update('r', { until: NOW + 1000 }); return fn(s.client) } })
  await sn.api.tick(NOW)
  assert.equal(s.in('Snoozed').length, 1)
  assert.equal(await snoozer([record()], s, { locked: true }).api.wake('r', NOW), 'locked')
  assert.equal(await snoozer([record({ messageId: '<no@example.test>' })], s).api.wake('r', NOW), 'gone')
})

test('two ticks at once move a message once', async () => {
  const s = mailServer({ INBOX: [], Snoozed: [mail(1, '<a@example.test>')] })
  const sn = snoozer([record()], s)
  await Promise.all([sn.api.tick(NOW), sn.api.tick(NOW)])
  assert.equal(s.in('INBOX').length, 1)
  assert.equal(sn.calls.run, 1)
})

test('rescheduling and waking target the selected duplicate even in reverse order', async () => {
  const s = mailServer({ INBOX: [mail(1), mail(2, mail(1).messageId)] })
  const b = book()
  await snooze(s, b, 'INBOX', 1)
  await snooze(s, b, 'INBOX', 2)
  await snooze(s, b, 'Snoozed', 101, NOW + 100)
  assert.equal(b.records[1].until, NOW + 100)
  await wakeRecord(s.client, b.records[1])
  assert.equal(s.in('INBOX')[0].subject, 'Subject 2')
  assert.equal(await wakeRecord(s.client, b.records[1], b.records), 'gone')
  assert.equal(s.in('Snoozed').length, 1)
})

const copies = (...subjects) => subjects.map((subject, i) => ({ uid: i + 1, messageId: '<same@example.test>', subject }))
const same = (id, over) => record({ id, messageId: '<same@example.test>', ...over })
const subjectsIn = (s, path) => s.in(path).map((m) => m.subject)

test('records without a stored UID take identical copies by their time, one each', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('First', 'Second') })
  const records = [same('one'), same('two', { until: NOW + 1000 })]
  assert.equal(await wakeRecord(s.client, records[1], records), 'woken')
  assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['Second'], ['First']])
})

test('a record never takes the copy that another record holds by its UID', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('Held') })
  const records = [same('old'), same('held', { snoozedUid: 1, until: NOW + 1000 })]
  const sn = snoozer(records, s)
  await sn.api.tick(NOW)
  assert.deepEqual(subjectsIn(s, 'Snoozed'), ['Held'])
  assert.deepEqual(sn.store.records.map((r) => r.id), ['held'])
  await sn.api.tick(NOW + 1000)
  assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['Held'], []])
})

test('a copy that got a new UID is still woken by its record', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('Moved out and back') })
  const sn = snoozer([same('one', { snoozedUid: 40 })], s)
  await sn.api.tick(NOW)
  assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['Moved out and back'], []])
})

test('after a changed UIDVALIDITY every due record wakes one copy and none stays behind', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('First', 'Second', 'Third') })
  s.client.validity = 9n
  const sn = snoozer([same('a', { snoozedUid: 3, validity: '1', until: NOW + 2 }), same('b', { snoozedUid: 1, validity: '1' }), same('c')], s)
  await sn.api.tick(NOW)
  assert.equal(s.in('Snoozed').length, 1)
  await sn.api.tick(NOW + 2)
  assert.equal(s.in('Snoozed').length, 0)
  assert.equal(s.in('INBOX').length, 3)
  assert.equal(sn.store.records.filter((r) => r.wokenAt !== undefined).length, 3)
})

test('a new time for a copy without a stored UID stays with that copy', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('First', 'Second') })
  const b = book()
  b.remember(same('one'))
  b.remember(same('two', { until: NOW + 1000 }))
  await snooze(s, b, 'Snoozed', 2, NOW + 500)
  assert.deepEqual(b.records.map((r) => [r.id, r.until, r.snoozedUid]), [['one', NOW, 1], ['two', NOW + 500, 2]])
  await snooze(s, b, 'Snoozed', 1, NOW + 9000)
  assert.equal(await wakeRecord(s.client, b.records[1], b.records), 'woken')
  assert.deepEqual(subjectsIn(s, 'INBOX'), ['Second'])
})

test('Wake Now during the automatic wake of an identical copy loses neither', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('First', 'Second') })
  const sn = snoozer([same('one'), same('two', { until: NOW + 1000 })], s)
  const move = s.client.messageMove
  s.client.messageMove = async (...args) => {
    const moved = await move(...args)
    await new Promise((resolve) => setImmediate(resolve))
    return moved
  }
  await Promise.all([sn.api.tick(NOW), sn.api.wake('two', NOW)])
  assert.deepEqual(subjectsIn(s, 'Snoozed'), [])
  assert.deepEqual(sn.store.records.map((r) => r.wokenAt), [NOW, NOW])
})

const YEAR = 365 * 86_400_000

test('a record whose copy was moved out does not take the copy of a record that is due earlier', async () => {
  for (const stored of [{}, { snoozedUid: 40, validity: '7' }]) {
    const s = mailServer({ INBOX: [], Snoozed: copies('Snoozed again') })
    const sn = snoozer([same('year', { until: NOW + YEAR, ...stored }), same('tomorrow', stored)], s)
    await sn.api.tick(NOW)
    assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['Snoozed again'], []])
    assert.deepEqual(sn.store.records.map((r) => [r.id, r.wokenAt]), [['year', undefined], ['tomorrow', NOW]])
  }
})

test('a new time goes to the record that will wake the copy, not to a stale one', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('Snoozed again') })
  const b = book()
  b.remember(same('year', { until: NOW + YEAR }))
  b.remember(same('tomorrow'))
  await snooze(s, b, 'Snoozed', 1, NOW + 500)
  assert.deepEqual(b.records.map((r) => [r.id, r.until, r.snoozedUid]), [['year', NOW + YEAR, undefined], ['tomorrow', NOW + 500, 1]])
})

test('a record that is not tried any more does not keep the copy from one that is', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('Only copy') })
  const sn = snoozer([same('given-up', { until: NOW - 1000, refusals: 5 }), same('healthy')], s)
  await sn.api.tick(NOW)
  assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['Only copy'], []])
})

function loseReplyOnce(s) {
  const move = s.client.messageMove
  let lost = false
  s.client.messageMove = async (...args) => {
    const moved = await move(...args)
    if (lost) return moved
    lost = true
    throw new Error('socket was closed unexpectedly')
  }
}

test('a move whose reply was lost is not repeated on an identical copy by the retry', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('First', 'Second') })
  loseReplyOnce(s)
  const sn = snoozer([same('one'), same('two', { until: NOW + YEAR })], s, { run: (_a, fn) => fn(s.client).catch(() => fn(s.client)) })
  await sn.api.tick(NOW)
  assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['First'], ['Second']])
  assert.deepEqual(sn.store.records.map((r) => r.wokenAt), [NOW, undefined])
})

test('until a lost reply is checked, the other copy keeps its own record', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('First', 'Second') })
  loseReplyOnce(s)
  const sn = snoozer([same('one'), same('two', { until: NOW + YEAR })], s)
  await sn.api.tick(NOW)
  assert.equal(await sn.api.wake('two', NOW), 'woken')
  assert.deepEqual(subjectsIn(s, 'INBOX'), ['First', 'Second'])
  await sn.api.tick(NOW + 600_000)
  assert.deepEqual(sn.store.records.map((r) => r.wokenAt), [NOW + 600_000, NOW])
})

test('a refused move leaves the record able to wake the copy after it got a new UID', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('Refused first') })
  const sn = snoozer([same('one')], s)
  s.client.refuseMove = true
  await sn.api.tick(NOW)
  assert.equal(sn.store.records[0].moving, false)
  s.client.refuseMove = false
  s.renumber('Snoozed')
  await sn.api.tick(NOW + 600_000)
  assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['Refused first'], []])
})

test('a move that never arrived is made later, also when the copy got a new UID', async () => {
  const s = mailServer({ INBOX: [], Snoozed: copies('Dropped before the move') })
  const sn = snoozer([same('one')], s)
  const { messageMove, search } = s.client
  s.client.messageMove = async () => {
    s.client.search = async () => { throw new Error('connection is closed') }
    throw new Error('socket was closed unexpectedly')
  }
  await sn.api.tick(NOW)
  Object.assign(s.client, { messageMove, search })
  s.renumber('Snoozed')
  await sn.api.tick(NOW + 600_000)
  assert.deepEqual([subjectsIn(s, 'INBOX'), subjectsIn(s, 'Snoozed')], [['Dropped before the move'], []])
})

test('choosing a new time after five refusals lets this copy wake again', async () => {
  const server = mailServer({ INBOX: [mail(1)], Snoozed: [] })
  const b = book()
  await snooze(server, b, 'INBOX', 1)
  b.records[0].refusals = 5
  const { record } = await snooze(server, b, 'Snoozed', server.in('Snoozed')[0].uid, NOW + 1000)
  assert.equal(record.refusals, 0)
  const sn = snoozer(b.records, server)
  await sn.api.tick(NOW + 1000)
  assert.equal(server.in('INBOX').length, 1)
  assert.equal(sn.store.records[0].wokenAt, NOW + 1000)
})
