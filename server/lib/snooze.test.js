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
    get mailbox() { return { path: open } },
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
  return { client, in: (path) => [...(boxes.get(path)?.values() ?? [])] }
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
  assert.equal(await wakeRecord(s.client, b.records[1]), 'gone')
  assert.equal(s.in('Snoozed').length, 1)
})
