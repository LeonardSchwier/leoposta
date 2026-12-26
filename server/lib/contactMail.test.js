import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailWith, addressList } from './contactMail.js'

function fakeClient(folders, hits) {
  let open = ''
  return {
    usable: true,
    list: async () => folders,
    getMailboxLock: async (path) => { open = path; return { release() {} } },
    search: async () => { if (hits[open] === 'fail') throw new Error('NO'); return (hits[open] || []).map((h) => h.uid) },
    fetch: async function * () { for (const h of hits[open]) yield { uid: h.uid, internalDate: new Date(h.date), envelope: { subject: h.subject, from: [{ address: 'erika@example.test' }] } } },
    download: async () => ({ content: (async function * () {})() })
  }
}

test('mail of all folders but junk and trash comes newest first, and a failing folder is named', async () => {
  const folders = [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' }, { path: 'Junk', specialUse: '\\Junk' }, { path: 'Trash', specialUse: '\\Trash' }, { path: 'Broken' }, { path: 'Parent', flags: new Set(['\\Noselect']) }]
  const found = await mailWith(fakeClient(folders, {
    INBOX: [{ uid: 1, date: '2030-01-01', subject: 'old' }],
    Sent: [{ uid: 7, date: '2030-02-01', subject: 'new' }],
    Junk: [{ uid: 2, date: '2030-03-01', subject: 'spam' }],
    Broken: 'fail'
  }), ['erika@example.test'])
  assert.deepEqual(found.messages.map((m) => [m.folder, m.subject]), [['Sent', 'new'], ['INBOX', 'old']])
  assert.deepEqual(found.failed, ['Broken'])
  assert.equal(found.total, 2)
})

test('only plain addresses are searched', () => {
  assert.deepEqual(addressList('a@example.test'), ['a@example.test'])
  assert.equal(addressList(['a@example.test', 'b']), null)
  assert.equal(addressList('a@example.test\r\nLOGOUT'), null)
  assert.equal(addressList(Array(11).fill('a@example.test')), null)
})
