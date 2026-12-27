import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { syncAccount } from './sync.js'
import { LIST_QUERY } from '../messageEntry.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-sync-'))

function eml(uid, text = `body ${uid}`) {
  return Buffer.from(`From: Erika Muster <erika@example.test>\r\nTo: max@example.test\r\nSubject: Mail ${uid}\r\nMessage-ID: <m${uid}@example.test>\r\nDate: Mon, 01 Jan 2024 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\n${text}\r\n`)
}

function fakeClient(boxes) {
  const calls = { fetch: [], locks: [], source: 0 }
  const client = {
    calls,
    boxes,
    async list() { return Object.keys(boxes).map((p) => ({ path: p, delimiter: '/', specialUse: boxes[p].specialUse })) },
    async getMailboxLock(p) {
      calls.locks.push(p)
      const b = boxes[p]
      client.mailbox = { uidValidity: BigInt(b.uidValidity), uidNext: b.uidNext ?? Math.max(0, ...Object.keys(b.messages).map(Number)) + 1 }
      return { release() {} }
    },
    async status() { const b = boxes[calls.locks.at(-1)]; return b.modseq == null ? {} : { highestModseq: BigInt(b.modseq) } },
    async search() { const p = client.mailbox; void p; return Object.keys(boxes[calls.locks.at(-1)].messages).map(Number).sort((a, b) => a - b) },
    async *fetch(range, query, options = {}) {
      const b = boxes[calls.locks.at(-1)]
      calls.fetch.push({ range, source: Boolean(query.source), changedSince: options.changedSince })
      const uids = String(range).split(',').flatMap((r) => { const [a, z] = r.split(':').map((x) => (x === '*' ? 1e6 : Number(x))); return z ? Array.from({ length: z - a + 1 }, (_, i) => a + i) : [a] })
      for (const uid of uids) {
        const m = b.messages[uid]
        if (!m) continue
        if (options.changedSince !== undefined && !((m.modseq || 0) > Number(options.changedSince))) continue
        if (query.source) calls.source++
        yield { uid, flags: new Set(m.flags || []), size: m.raw.length, internalDate: new Date('2024-01-01T10:00:00Z'),
          envelope: { subject: `Mail ${uid}`, messageId: `<m${uid}@example.test>`, from: [{ name: 'Erika Muster', address: 'erika@example.test' }], to: [{ address: 'max@example.test' }] },
          source: query.source ? m.raw : undefined }
      }
    },
  }
  return client
}

const mk = (uids, flags = []) => Object.fromEntries(uids.map((u) => [u, { raw: eml(u), flags }]))

test('first copy: every folder gets rows, then every body, newest first', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2, 3]) }, Sent: { uidValidity: 5, messages: mk([1]) } })
  const progress = []
  await syncAccount({ client, store, onProgress: (p) => progress.push(p) })
  assert.deepEqual(store.uids('INBOX'), [1, 2, 3])
  assert.deepEqual(store.counts(), { folders: 2, messages: 4, bodies: 4, bytes: store.counts().bytes })
  assert.match(fs.readFileSync(store.bodyPath('INBOX', 2), 'utf8'), /Subject: Mail 2/)
  assert.deepEqual(store.search('body 3').map((m) => m.uid), [3])
  assert.equal(progress.at(-1).done, true)
  assert.equal(progress.at(-1).bodies, 4)
  store.close()
})

test('the body fetch never marks mail read: it uses PEEK semantics through source only', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2]) } })
  await syncAccount({ client, store })
  assert.ok(client.calls.fetch.some((c) => c.source))
  assert.deepEqual(JSON.parse(store.message('INBOX', 1).flags), [])
  store.close()
})

test('a second pass fetches only new mail, picks up flag changes and removes expunged mail', async () => {
  const store = openStore(tmp())
  const boxes = { INBOX: { uidValidity: 1, messages: mk([1, 2, 3]) } }
  const client = fakeClient(boxes)
  await syncAccount({ client, store })
  const before = client.calls.source
  delete boxes.INBOX.messages[2]
  boxes.INBOX.messages[1].flags = ['\\Seen']
  boxes.INBOX.messages[4] = { raw: eml(4), flags: [] }
  await syncAccount({ client, store })
  assert.equal(client.calls.source - before, 1)
  assert.deepEqual(store.uids('INBOX'), [1, 3, 4])
  assert.deepEqual(JSON.parse(store.message('INBOX', 1).flags), ['\\Seen'])
  assert.equal(fs.existsSync(store.bodyPath('INBOX', 2)), false)
  store.close()
})

test('a changed UIDVALIDITY drops that folder and copies it again', async () => {
  const store = openStore(tmp())
  const boxes = { INBOX: { uidValidity: 1, messages: mk([1, 2]) } }
  const client = fakeClient(boxes)
  await syncAccount({ client, store })
  boxes.INBOX.uidValidity = 2
  boxes.INBOX.messages = { 1: { raw: eml(1, 'fresh'), flags: [] } }
  await syncAccount({ client, store })
  assert.deepEqual(store.uids('INBOX'), [1])
  assert.equal(store.getFolder('INBOX').uidvalidity, 2)
  assert.match(fs.readFileSync(store.bodyPath('INBOX', 1), 'utf8'), /fresh/)
  store.close()
})

test('a lost connection in the middle of the body pass keeps what was copied; the next pass resumes', async () => {
  const store = openStore(tmp())
  const boxes = { INBOX: { uidValidity: 1, messages: mk([1, 2, 3, 4]) } }
  const client = fakeClient(boxes)
  const real = client.fetch
  let n = 0
  client.fetch = async function* (range, query) {
    for await (const m of real.call(client, range, query)) {
      if (query.source && ++n === 3) throw new Error('connection lost')
      yield m
    }
  }
  await assert.rejects(syncAccount({ client, store, batch: 10 }), /connection lost/)
  assert.equal(store.counts().bodies, 2)
  client.fetch = real
  await syncAccount({ client, store })
  assert.equal(store.counts().bodies, 4)
  store.close()
})

test('a folder that cannot be opened is skipped and reported, the others still copy', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ Bad: { uidValidity: 1, messages: mk([1]) }, INBOX: { uidValidity: 1, messages: mk([1]) } })
  const lock = client.getMailboxLock
  client.getMailboxLock = async (p) => { if (p === 'Bad') throw new Error('no access'); return lock(p) }
  const progress = []
  await syncAccount({ client, store, onProgress: (p) => progress.push(p) })
  assert.deepEqual(store.uids('INBOX'), [1])
  assert.deepEqual(progress.at(-1).failed, [{ folder: 'Bad', error: 'no access' }])
  store.close()
})

test('a message over the size limit keeps its row but is not downloaded', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2]) } })
  await syncAccount({ client, store, maxBytes: 1 })
  assert.deepEqual(store.uids('INBOX'), [1, 2])
  assert.equal(store.counts().bodies, 0)
  store.close()
})

test('rows keep the list entry the UI shows, with a preview once the body is there', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2]) } })
  await syncAccount({ client, store })
  const page = store.listMessages('INBOX', 10, 0)
  assert.equal(page.total, 2)
  const m = store.entry('INBOX', 2)
  assert.equal(m.id, '2')
  assert.equal(m.fromAddress, 'erika@example.test')
  assert.deepEqual(m.to, ['max@example.test'])
  assert.equal(m.subject, 'Mail 2')
  assert.equal(m.snippet, 'body 2')
  assert.equal(m.folder, 'INBOX')
  store.close()
})

test('the metadata pass asks for the same fields as the list route', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1]) } })
  const queries = []
  const real = client.fetch
  client.fetch = (range, query, opts) => { queries.push(query); return real.call(client, range, query, opts) }
  await syncAccount({ client, store })
  const meta = queries.find((q) => q.envelope)
  for (const k of Object.keys(LIST_QUERY)) assert.ok(meta[k], k)
  store.close()
})

test('with too little free disk space the bodies are not copied, and the run says why; the metadata is', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2, 3]) } })
  const progress = []
  await syncAccount({ client, store, hasRoom: () => false, onProgress: (p) => progress.push(p) })
  assert.deepEqual(store.uids('INBOX'), [1, 2, 3])
  assert.equal(store.counts().bodies, 0)
  assert.equal(progress.at(-1).paused, 'low-disk')
  assert.equal(progress.at(-1).done, false)
  store.close()
})

test('copying carries on from where it stopped once there is room again', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2, 3, 4]) } })
  let calls = 0
  await syncAccount({ client, store, batch: 2, hasRoom: () => ++calls <= 1 })
  assert.equal(store.counts().bodies, 2)
  const progress = []
  await syncAccount({ client, store, onProgress: (p) => progress.push(p) })
  assert.equal(store.counts().bodies, 4)
  assert.equal(progress.at(-1).paused, '')
  assert.equal(progress.at(-1).done, true)
  store.close()
})

test('with CONDSTORE a second run fetches no flags when nothing changed, and only the changed ones when something did', async () => {
  const store = openStore(tmp())
  const box = { uidValidity: 1, modseq: 10, messages: mk([1, 2, 3]) }
  const client = fakeClient({ INBOX: box })
  await syncAccount({ client, store })
  assert.equal(store.getFolder('INBOX').highestmodseq, '10')

  const before = client.calls.fetch.length
  await syncAccount({ client, store })
  assert.equal(client.calls.fetch.slice(before).filter((f) => !f.source).length, 0)

  box.modseq = 12
  box.messages[2] = { ...box.messages[2], flags: ['\\Seen'], modseq: 12 }
  const mark = client.calls.fetch.length
  await syncAccount({ client, store })
  const flagFetches = client.calls.fetch.slice(mark).filter((f) => !f.source)
  assert.equal(flagFetches.length, 1)
  assert.equal(flagFetches[0].changedSince, 10n)
  assert.deepEqual(JSON.parse(store.message('INBOX', 2).flags), ['\\Seen'])
  assert.equal(store.getFolder('INBOX').highestmodseq, '12')
})

test('without CONDSTORE every run compares the flags of all kept messages', async () => {
  const store = openStore(tmp())
  const box = { uidValidity: 1, messages: mk([1, 2]) }
  const client = fakeClient({ INBOX: box })
  await syncAccount({ client, store })
  box.messages[1] = { ...box.messages[1], flags: ['\\Flagged'] }
  await syncAccount({ client, store })
  assert.deepEqual(JSON.parse(store.message('INBOX', 1).flags), ['\\Flagged'])
})

test('the body pass reports each group it fetched to the pacer', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2, 3, 4]) } })
  const paced = []
  await syncAccount({ client, store, batch: 2, pace: async (bytes) => { paced.push(bytes) } })
  assert.equal(paced.length, 2)
  assert.ok(paced.every((b) => b > 0))
})

test('progress carries the usage; a message over the limit keeps its row but no body and is counted', async () => {
  const store = openStore(tmp())
  const boxes = { INBOX: { uidValidity: 1, messages: { 1: { raw: eml(1) }, 2: { raw: eml(2, 'y'.repeat(5000)) } } } }
  const client = fakeClient(boxes)
  let last
  await syncAccount({ client, store, maxBytes: 1000, onProgress: (p) => { last = p } })
  assert.equal(store.counts().bodies, 1)
  assert.equal(last.usage.tooLarge, 1)
  assert.equal(last.usage.folders[0].messages, 2)
  assert.equal(last.usage.estimate, boxes.INBOX.messages[1].raw.length + boxes.INBOX.messages[2].raw.length)
  assert.equal(last.usage.mail, last.bytes)
  assert.equal(last.done, true)
  store.close()
})

test('progress is not recomputed for every downloaded message', async () => {
  const store = openStore(tmp())
  let computed = 0
  const usage = store.usage
  store.usage = (max) => { computed++; return usage(max) }
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk(Array.from({ length: 60 }, (_, i) => i + 1)) } })
  const seen = []
  await syncAccount({ client, store, onProgress: (p) => seen.push(p), clock: () => 0 })
  assert.equal(computed, 2)
  assert.equal(seen.at(-1).bodies, 60)
  assert.equal(seen.at(-1).done, true)
  store.close()
})

test('progress still arrives during a long body download', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: mk([1, 2, 3, 4]) } })
  const seen = []
  let time = 0
  const saveBody = store.saveBody
  store.saveBody = (...args) => { time += 1000; return saveBody(...args) }
  await syncAccount({ client, store, onProgress: (p) => seen.push(p.bodies), clock: () => time })
  assert.ok(seen.includes(2), `progress seen: ${seen}`)
  store.close()
})

test('external rename retires stale bodies and search hits but keeps a pending local folder', async () => {
  const store = openStore(tmp())
  const client = fakeClient({ INBOX: { uidValidity: 1, messages: {} }, Before: { uidValidity: 2, messages: mk([8]) } })
  await syncAccount({ store, client })
  const file = store.bodyPath('Before', 8)
  store.setFolder('Local')
  store.enqueue({ kind: 'folder-create', folder: 'Local', uid: 0, payload: {} })
  client.boxes.After = client.boxes.Before
  delete client.boxes.Before
  await syncAccount({ store, client })
  assert.ok(store.getFolder('Local'))
  assert.equal(store.getFolder('Before'), null)
  assert.equal(fs.existsSync(file), false)
  assert.deepEqual(store.search('body 8').map(m => m.folder), ['After'])
  store.close()
})
