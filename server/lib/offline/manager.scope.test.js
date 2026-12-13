import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createManager } from './manager.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-mgrscope-'))
const acct = { id: 'acct-1', email: 'erika@example.test' }

function client(searches) {
  let locked = ''
  return {
    connect: async () => {},
    logout: async () => {},
    list: async () => [{ path: 'INBOX', delimiter: '/' }, { path: 'Archive', delimiter: '/' }],
    getMailboxLock: async (p) => { locked = p; return { release() {} } },
    get mailbox() { return { uidValidity: 1n, uidNext: 2, path: locked } },
    search: async (query) => { searches.push({ folder: locked, query }); return [1] },
    async *fetch(range, q) {
      for (const uid of String(range).split(',').map(Number)) {
        yield { uid, flags: new Set(), size: 10, internalDate: new Date(), envelope: { subject: 'a' }, source: q.source ? Buffer.from('Subject: a\r\n\r\nhi') : undefined }
      }
    },
  }
}

test('the saved scope reaches the sync: a skipped folder is not copied and the status lists every folder as available', async () => {
  const searches = []
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => client(searches) })
  assert.deepEqual(await m.setScope(acct.email, { scope: '3m', skip: ['Archive'] }), { scope: '3m', skip: ['Archive'] })
  await m.syncNow(acct.email)
  const s = m.status().accounts[0]
  assert.deepEqual(s.scope, { scope: '3m', skip: ['Archive'] })
  assert.deepEqual(s.available, ['INBOX', 'Archive'])
  assert.equal(s.folders, 1)
  assert.deepEqual(searches.map((x) => x.folder), ['INBOX'])
  assert.ok(searches[0].query.since instanceof Date)
  m.stop()
})

test('setScope refuses an invalid scope and an unknown account and keeps the old one', async () => {
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => client([]) })
  assert.equal(await m.setScope(acct.email, { scope: 'nope' }), null)
  assert.equal(await m.setScope('nobody@example.test', { scope: 'all' }), null)
  assert.deepEqual(m.status().accounts[0].scope, { scope: 'all', skip: [] })
  m.stop()
})

test('removing the copy of an account also forgets its scope', async () => {
  const dataDir = tmp()
  const m = createManager({ hasRoom: () => true, dataDir, accounts: () => [acct], makeClient: () => client([]) })
  await m.setScope(acct.email, { scope: '12m', skip: [] })
  await m.removeCopy(acct)
  assert.deepEqual(m.scopeOf(acct), { scope: 'all', skip: [] })
  assert.equal(fs.existsSync(path.join(dataDir, 'offline', 'scope.json')), false)
})
