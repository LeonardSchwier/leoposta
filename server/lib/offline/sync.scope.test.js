import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { syncAccount } from './sync.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-scope-'))
const NOW = new Date('2026-12-13T12:00:00Z')

function eml(uid) {
  return Buffer.from(`From: Erika Muster <erika@example.test>\r\nTo: max@example.test\r\nSubject: Mail ${uid}\r\nMessage-ID: <m${uid}@example.test>\r\nDate: Mon, 01 Jan 2024 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nbody ${uid}\r\n`)
}

function fakeClient(boxes, hooks = {}) {
  const calls = { search: [], locks: [] }
  let current = ''
  return {
    calls,
    async list() { return Object.keys(boxes).map((p) => ({ path: p, delimiter: '/' })) },
    async getMailboxLock(p) {
      calls.locks.push(p)
      current = p
      this.mailbox = { uidValidity: 1n, uidNext: 100 }
      return { release() {} }
    },
    async status() { return {} },
    async search(query) {
      calls.search.push({ folder: current, query })
      if (hooks.searchFails) return false
      const all = Object.entries(boxes[current])
      const kept = query.since ? all.filter(([, m]) => m.date >= query.since) : all
      return kept.map(([uid]) => Number(uid)).sort((a, b) => a - b)
    },
    async *fetch(range, query) {
      const box = boxes[current]
      for (const uid of String(range).split(',').map(Number)) {
        const m = box[uid]
        if (!m) continue
        yield { uid, flags: new Set(), size: 100, internalDate: m.date,
          envelope: { subject: `Mail ${uid}`, messageId: `<m${uid}@example.test>`, from: [{ address: 'erika@example.test' }], to: [{ address: 'max@example.test' }] },
          source: query.source ? eml(uid) : undefined }
      }
    },
  }
}

const mail = (daysAgo) => ({ date: new Date(NOW.getTime() - daysAgo * 86400000) })
const boxes = () => ({
  INBOX: { 1: mail(300), 2: mail(200), 3: mail(10) },
  Archive: { 1: mail(5), 2: mail(500) },
  Sent: { 1: mail(30) },
})
const run = (store, client, scope) => syncAccount({ client, store, scope, now: () => NOW })

test('the default scope copies every folder and every message, with no date limit', async () => {
  const store = openStore(tmp())
  const client = fakeClient(boxes())
  await run(store, client, undefined)
  assert.deepEqual(store.folders().map((f) => f.path), ['Archive', 'INBOX', 'Sent'])
  assert.deepEqual(store.uids('INBOX'), [1, 2, 3])
  assert.ok(client.calls.search.every((c) => c.query.all === true && !c.query.since))
  store.close()
})

test('a window copies only messages inside it, metadata and bodies', async () => {
  const store = openStore(tmp())
  const client = fakeClient(boxes())
  await run(store, client, { scope: '3m', skip: [] })
  assert.deepEqual(store.uids('INBOX'), [3])
  assert.deepEqual(store.uids('Archive'), [1])
  assert.deepEqual(store.counts().bodies, 3)
  assert.ok(client.calls.search.every((c) => c.query.since instanceof Date))
  assert.equal(client.calls.search[0].query.since.toISOString(), '2026-09-13T00:00:00.000Z')
  store.close()
})

test('widening the window brings the older messages in; narrowing removes them from the copy and their files', async () => {
  const store = openStore(tmp())
  const server = boxes()
  await run(store, fakeClient(server), { scope: '12m', skip: [] })
  assert.deepEqual(store.uids('INBOX'), [1, 2, 3])
  assert.deepEqual(store.uids('Archive'), [1])
  const file = store.bodyPath('INBOX', 1)
  assert.ok(fs.existsSync(file))
  await run(store, fakeClient(server), { scope: '3m', skip: [] })
  assert.deepEqual(store.uids('INBOX'), [3])
  assert.equal(fs.existsSync(file), false)
  await run(store, fakeClient(server), { scope: 'all', skip: [] })
  assert.deepEqual(store.uids('INBOX'), [1, 2, 3])
  assert.deepEqual(store.uids('Archive'), [1, 2])
  store.close()
})

test('skipped folders are never opened and are dropped from the copy; INBOX cannot be skipped', async () => {
  const store = openStore(tmp())
  const client = fakeClient(boxes())
  const states = []
  await syncAccount({ client, store, scope: { scope: 'all', skip: ['Archive', 'INBOX'] }, now: () => NOW, onProgress: (p) => states.push(p) })
  assert.deepEqual(client.calls.locks.sort(), ['INBOX', 'Sent'])
  assert.deepEqual(store.folders().map((f) => f.path), ['INBOX', 'Sent'])
  assert.equal(states.at(-1).folders, 2)
  assert.deepEqual(states.at(-1).available, ['INBOX', 'Archive', 'Sent'])
  assert.equal(states.at(-1).done, true)
  store.close()
})

test('a folder that was copied and is then skipped loses its rows and files; ticking it again copies it again', async () => {
  const store = openStore(tmp())
  const server = boxes()
  await run(store, fakeClient(server), undefined)
  const file = store.bodyPath('Archive', 1)
  assert.ok(fs.existsSync(file))
  await run(store, fakeClient(server), { scope: 'all', skip: ['Archive'] })
  assert.equal(store.getFolder('Archive'), null)
  assert.deepEqual(store.uids('Archive'), [])
  assert.equal(fs.existsSync(file), false)
  assert.equal(store.search('body').filter((m) => m.folder === 'Archive').length, 0)
  await run(store, fakeClient(server), undefined)
  assert.deepEqual(store.uids('Archive'), [1, 2])
  store.close()
})

test('when the server answers the date search with a failure, nothing is removed from the copy', async () => {
  const store = openStore(tmp())
  const server = boxes()
  await run(store, fakeClient(server), undefined)
  const failed = []
  await syncAccount({ client: fakeClient(server, { searchFails: true }), store, scope: { scope: '3m', skip: [] }, now: () => NOW, onProgress: () => {} }).catch((e) => failed.push(e))
  assert.equal(failed.length, 1)
  assert.deepEqual(store.uids('INBOX'), [1, 2, 3])
  store.close()
})
