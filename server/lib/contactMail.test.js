import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailWith, addressList } from './contactMail.js'

function fakeRun(folders, hits) {
  let open = ''
  const client = {
    list: async () => folders,
    getMailboxLock: async (path) => { open = path; return { release() {} } },
    search: async () => { if (hits[open] === 'fail') throw new Error('NO'); return (hits[open] || []).map((h) => h.uid) },
    fetch: async function * () { for (const h of hits[open]) yield { uid: h.uid, internalDate: new Date(h.date), envelope: { messageId: h.id, subject: h.subject, from: [{ address: h.from || 'erika@example.test' }] } } }
  }
  const calls = []
  const run = async (fn) => { calls.push(1); return fn(client) }
  run.calls = calls
  return run
}

test('mail of all folders but junk and trash comes newest first, and a failing folder is named', async () => {
  const folders = [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' }, { path: 'Junk', specialUse: '\\Junk' }, { path: 'Trash', specialUse: '\\Trash' }, { path: 'Broken' }, { path: 'Parent', flags: new Set(['\\Noselect']) }]
  const run = fakeRun(folders, {
    INBOX: [{ uid: 1, date: '2030-01-01', subject: 'old' }],
    Sent: [{ uid: 7, date: '2030-02-01', subject: 'new' }],
    Junk: [{ uid: 2, date: '2030-03-01', subject: 'spam' }],
    Broken: 'fail'
  })
  const found = await mailWith(run, ['erika@example.test'])
  assert.deepEqual(found.messages.map((m) => [m.folder, m.subject]), [['Sent', 'new'], ['INBOX', 'old']])
  assert.deepEqual(found.failed, ['Broken'])
  assert.equal(found.total, 2)
  assert.equal(run.calls.length, 4)
})

test('a longer address that only contains the contact is left out, and All Mail copies count once', async () => {
  const found = await mailWith(fakeRun([{ path: 'All', specialUse: '\\All' }, { path: 'INBOX' }], {
    INBOX: [{ uid: 1, id: '<a>', date: '2030-01-01', subject: 'kept' }, { uid: 2, date: '2030-01-02', subject: 'jan', from: 'jerika@example.test' }],
    All: [{ uid: 5, id: '<a>', date: '2030-01-01', subject: 'kept' }, { uid: 6, id: '<b>', date: '2029-01-01', subject: 'archived' }]
  }), ['erika@example.test'])
  assert.deepEqual(found.messages.map((m) => m.subject), ['kept', 'archived'])
  assert.equal(found.total, 2)
})

test('the search ends when nobody waits for it', async () => {
  const run = fakeRun([{ path: 'INBOX' }], {})
  await mailWith(run, ['erika@example.test'], () => true)
  assert.equal(run.calls.length, 1)
})

test('only plain addresses are searched', () => {
  assert.deepEqual(addressList('a@example.test'), ['a@example.test'])
  assert.equal(addressList(['a@example.test', 'b']), null)
  assert.equal(addressList('a@example.test\r\nLOGOUT'), null)
  assert.equal(addressList(Array(11).fill('a@example.test')), null)
})
