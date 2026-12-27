import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { openStore } from './store.js'
import { syncAccount, FULL_CHECK_MS } from './sync.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-qresync-'))
const T0 = new Date('2026-12-13T10:00:00Z')

function eml(uid) {
  return Buffer.from(`From: Erika Muster <erika@example.test>\r\nTo: max@example.test\r\nSubject: Mail ${uid}\r\nMessage-ID: <m${uid}@example.test>\r\nDate: Mon, 01 Jan 2024 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nbody ${uid}\r\n`)
}

function fakeServer(initial) {
  const box = { uidValidity: 7, modseq: 10, messages: {}, vanishedLog: [] }
  for (const uid of initial) box.messages[uid] = { flags: [], modseq: 1 }
  return {
    box,
    add(uid) { box.modseq++; box.messages[uid] = { flags: [], modseq: box.modseq } },
    remove(uid) { box.modseq++; delete box.messages[uid]; box.vanishedLog.push({ uid, modseq: box.modseq }) },
    flag(uid, flags) { box.modseq++; box.messages[uid] = { flags, modseq: box.modseq } },
  }
}

function fakeClient(server, { qresync = true, honour = true, lie = false } = {}) {
  const events = new EventEmitter()
  const calls = { searches: [], locks: [], fetches: [] }
  const box = server.box
  const client = {
    calls,
    enabled: new Set(qresync ? ['QRESYNC'] : []),
    on: (n, f) => events.on(n, f),
    off: (n, f) => events.off(n, f),
    async list() { return [{ path: 'INBOX', delimiter: '/' }] },
    async getMailboxLock(p, opts) {
      calls.locks.push(opts ? { ...opts } : null)
      const useQ = Boolean(opts && opts.changedSince !== undefined && client.enabled.has('QRESYNC') && honour)
      client.mailbox = { uidValidity: BigInt(box.uidValidity), uidNext: 100, path: p, highestModseq: BigInt(box.modseq), exists: lie ? Object.keys(box.messages).length + 1 : Object.keys(box.messages).length, qresync: useQ }
      if (useQ) {
        const since = Number(opts.changedSince)
        for (const v of box.vanishedLog) if (v.modseq > since) events.emit('expunge', { path: p, uid: v.uid, vanished: true, earlier: true })
        for (const [uid, m] of Object.entries(box.messages)) if (m.modseq > since && m.modseq !== 1) events.emit('flags', { path: p, uid: Number(uid), flags: new Set(m.flags) })
      }
      return { release() {} }
    },
    async status() { return { highestModseq: BigInt(box.modseq) } },
    async search(query) {
      calls.searches.push(query)
      const all = Object.keys(box.messages).map(Number).sort((a, b) => a - b)
      if (query.uid) { const from = Number(String(query.uid).split(':')[0]); const hit = all.filter((u) => u >= from); return hit.length ? hit : all.slice(-1) }
      return all
    },
    async *fetch(range, query, options = {}) {
      calls.fetches.push({ range: String(range), source: Boolean(query.source), changedSince: options.changedSince })
      const wanted = String(range).split(',').flatMap((r) => { const [a, z] = r.split(':').map((x) => (x === '*' ? 1e6 : Number(x))); return z ? Array.from({ length: Math.min(z, 1000) - a + 1 }, (_, i) => a + i) : [a] })
      for (const uid of wanted) {
        const m = box.messages[uid]
        if (!m) continue
        if (options.changedSince !== undefined && !(m.modseq > Number(options.changedSince))) continue
        yield { uid, flags: new Set(m.flags), size: 100, internalDate: new Date('2024-01-01T10:00:00Z'),
          envelope: { subject: `Mail ${uid}`, messageId: `<m${uid}@example.test>`, from: [{ address: 'erika@example.test' }], to: [{ address: 'max@example.test' }] },
          source: query.source ? eml(uid) : undefined }
      }
    },
  }
  return client
}

const at = (ms) => () => new Date(T0.getTime() + ms)
const run = (store, client, ms = 0) => syncAccount({ client, store, now: at(ms) })

test('the first pass is a full pass; a later pass within a day uses QRESYNC: no UID SEARCH ALL, vanished mail removed, new mail and flag changes picked up', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2, 3])
  await run(store, fakeClient(server))
  assert.deepEqual(store.uids('INBOX'), [1, 2, 3])
  server.remove(2)
  server.add(4)
  server.flag(1, ['\\Seen'])
  const client = fakeClient(server)
  const states = []
  await syncAccount({ client, store, now: at(60_000), onProgress: (p) => states.push(p) })
  assert.deepEqual(store.uids('INBOX'), [1, 3, 4])
  assert.deepEqual(JSON.parse(store.message('INBOX', 1).flags), ['\\Seen'])
  assert.equal(client.calls.locks[0].changedSince, 10n)
  assert.equal(states.at(-1).resynced, 1)
  assert.equal(client.calls.locks[0].uidValidity, 7n)
  assert.ok(client.calls.searches.every((q) => q.uid && !q.all))
  assert.equal(String(store.getFolder('INBOX').highestmodseq), String(server.box.modseq))
  assert.equal(fs.existsSync(store.bodyPath('INBOX', 2)), false)
  assert.ok(fs.existsSync(store.bodyPath('INBOX', 4)))
  store.close()
})

test('a pass with nothing new asks for nothing and keeps the copy', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2])
  await run(store, fakeClient(server))
  const client = fakeClient(server)
  await run(store, client, 1000)
  assert.deepEqual(store.uids('INBOX'), [1, 2])
  assert.equal(client.calls.fetches.length, 0)
  store.close()
})

test('without QRESYNC on the server the full comparison runs as before', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2, 3])
  await run(store, fakeClient(server, { qresync: false }))
  server.remove(3)
  const client = fakeClient(server, { qresync: false })
  await run(store, client, 1000)
  assert.deepEqual(store.uids('INBOX'), [1, 2])
  assert.equal(client.calls.locks[0], null)
  assert.ok(client.calls.searches.some((q) => q.all))
  store.close()
})

test('a server that does not honour the QRESYNC select (precondition failed) gets the full comparison', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2, 3])
  await run(store, fakeClient(server))
  server.remove(1)
  const client = fakeClient(server, { honour: false })
  await run(store, client, 1000)
  assert.deepEqual(store.uids('INBOX'), [2, 3])
  assert.ok(client.calls.searches.some((q) => q.all))
  store.close()
})

test('when the copy and the server disagree about the number of messages after QRESYNC, the full comparison corrects it', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2, 3])
  await run(store, fakeClient(server))
  delete server.box.messages[2]
  const client = fakeClient(server)
  await run(store, client, 1000)
  assert.ok(client.calls.searches.some((q) => q.all))
  assert.deepEqual(store.uids('INBOX'), [1, 3])
  store.close()
})

test('a full comparison is made again when the last one is older than a day', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2, 3])
  await run(store, fakeClient(server))
  server.remove(3)
  const quiet = fakeClient(server)
  await run(store, quiet, FULL_CHECK_MS - 1000)
  assert.equal(quiet.calls.searches.some((q) => q.all), false)
  const later = fakeClient(server)
  await run(store, later, FULL_CHECK_MS + 1000)
  assert.equal(later.calls.locks[0], null)
  assert.ok(later.calls.searches.some((q) => q.all))
  store.close()
})

test('a changed UIDVALIDITY drops the folder copy and copies it again in full', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2])
  await run(store, fakeClient(server))
  server.box.uidValidity = 8
  server.box.messages = { 1: { flags: [], modseq: 50 }, 5: { flags: [], modseq: 51 } }
  server.box.modseq = 51
  await run(store, fakeClient(server), 1000)
  assert.deepEqual(store.uids('INBOX'), [1, 5])
  assert.equal(store.getFolder('INBOX').uidvalidity, 8)
  store.close()
})

test('a pass without the event methods on the client (an older fake or client) keeps working', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1])
  const client = fakeClient(server)
  delete client.on
  await run(store, client)
  server.add(2)
  const again = fakeClient(server)
  delete again.on
  await run(store, again, 1000)
  assert.deepEqual(store.uids('INBOX'), [1, 2])
  store.close()
})

test('with a time window in the scope the full comparison is used, because the window needs the whole list', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1, 2])
  await syncAccount({ client: fakeClient(server), store, now: at(0), scope: { scope: '12m', skip: [] } })
  const client = fakeClient(server)
  await syncAccount({ client, store, now: at(1000), scope: { scope: '12m', skip: [] } })
  assert.equal(client.calls.locks[0], null)
  assert.ok(client.calls.searches.length > 0)
  store.close()
})

test('QRESYNC handles more UIDs than the JavaScript argument limit', async () => {
  const store = openStore(tmp())
  const server = fakeServer([1])
  await run(store, fakeClient(server))
  const client = fakeClient(server)
  const ids = Array.from({ length: 250000 }, (_, i) => i + 1)
  const lock = client.getMailboxLock
  client.getMailboxLock = async (...args) => {
    const held = await lock(...args)
    client.mailbox.exists = ids.length
    return held
  }
  const result = await run({ ...store, uids: () => ids }, client, 60000)
  assert.deepEqual(result.folders, ['INBOX'])
  assert.deepEqual(client.calls.searches, [{ uid: '250001:*' }])
  store.close()
})
