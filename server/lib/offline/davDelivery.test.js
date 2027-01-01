import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { calendarDraftRevision, flushDavOutbox } from './davOps.js'
import { CHANGED, queueSave, queueRemove } from './davQueue.js'
import { completeCalendarDraft } from './davDelivery.js'

const calendar = '/fixtures/calendar/'
const next = '/fixtures/work/'
const uid = 'draft'
const data = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:draft\r\nDTSTART:20270202T110000Z\r\nSUMMARY:Lunch\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'

async function submitted(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-delivery-'))
  const store = openStore(dir)
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  store.setCollections('calendar', [{ href: calendar }, { href: next }])
  const request = { collection: calendar, uid, kind: 'calendar', data }
  assert.equal(queueSave(store, { ...request, create: true }).queued, true)
  const href = store.pending()[0].payload.href
  const headers = { etag: '"submitted"' }
  const dav = {
    async request(method, url, body, _type, _account, _depth, conditions) {
      assert.deepEqual([method, url, body, conditions], ['PUT', href, data, { 'If-None-Match': '*' }])
      return { headers }
    }
  }
  assert.deepEqual(await flushDavOutbox({ acct: { id: 'fixture' }, store, dav }), { done: 1, failed: 0 })
  const identity = { calendar, uid, href, seen: '', draftRevision: calendarDraftRevision(data) }
  const current = { status: 200, headers }
  const options = { withCopy: async fn => fn(store), active: () => true, read: async () => current }
  return { store, href, request, identity, current, options }
}

for (const action of ['edit', 'move', 'delete']) {
  test('a completed draft carries its confirmed validator into the queued ' + action, async (t) => {
    const { store, href, request, identity, current, options } = await submitted(t)
    const calls = []
    options.read = async (path, condition) => {
      calls.push({ path, condition })
      return current
    }
    const result = await completeCalendarDraft(identity, options, (s, tag) => {
      assert.equal(tag, 'submitted')
      const edit = { ...request, data: data.replace('Lunch', 'Later') }
      if (action === 'move') return queueSave(s, { ...edit, collection: next, from: href, moveSource: { calendar, etag: tag } })
      if (action === 'edit') return queueSave(s, { ...edit, href, seen: tag })
      return queueRemove(s, { ...request, href, seen: tag })
    })
    assert.deepEqual(calls, [{ path: href, condition: { 'If-Match': '"submitted"' } }])
    assert.equal(result.queued, true)
    const operations = store.pending()
    assert.equal(operations.length, action === 'move' ? 2 : 1)
    const final = operations.at(-1)
    assert.equal(final.kind, action === 'edit' ? 'dav-put' : 'dav-delete')
    assert.equal(final.payload.etag, 'submitted')
    assert.equal(final.payload.verified, true)
    if (action === 'move') {
      assert.equal(result.sourceQueued, true)
      assert.equal(final.payload.waitsFor, operations[0].id)
    }
  })
}

test('invalid draft references are never used as addresses for a provider read', async t => {
  const { identity, options } = await submitted(t)
  options.read = () => assert.fail('Unexpected provider request')
  for (const change of [
    { href: '/other.ics' }, { seen: '*' }, { calendar: next }, { uid: 'other' },
    { draftRevision: '0'.repeat(64) }, { draftRevision: undefined },
  ]) assert.equal(await completeCalendarDraft({ ...identity, ...change }, options, () => assert.fail()), null)
})

test('an absent, changed, weak or unverifiable provider version never changes the queue', async t => {
  const { store, identity, options } = await submitted(t)
  for (const value of [undefined, 'W/"submitted"', 'submitted', '"changed"', '"submitted", "other"']) {
    options.read = async () => ({ status: 200, headers: { etag: value } })
    assert.deepEqual(await completeCalendarDraft(identity, options, () => assert.fail()), { conflict: CHANGED })
  }
  for (const read of [
    async () => ({ status: 204, headers: { etag: '"submitted"' } }),
    async () => { throw new Error('Offline') }
  ]) assert.deepEqual(await completeCalendarDraft(identity, { ...options, read }, () => assert.fail()), { conflict: CHANGED })
  assert.deepEqual(store.pending(), [])
})

test('a late read cannot commit after an account switch, lock, refresh or competing edit', async t => {
  for (const state of ['switch', 'lock', 'refresh', 'edit', 'removed', 'reopen']) {
    const { store, href, request, identity, current, options } = await submitted(t)
    let available = true
    let opens = 0
    options.active = () => available
    options.withCopy = async fn => {
      if (++opens === 2 && state === 'reopen') available = false
      return fn(store)
    }
    options.read = async () => {
      if (state === 'switch' || state === 'lock') available = false
      if (state === 'refresh') store.upsertObjects('calendar', calendar, [{ uid, data, href, verified: true, etag: 'submitted' }])
      if (state === 'removed') store.removeObjects('calendar', [href])
      if (state === 'edit') assert.equal(queueSave(store, { ...request, href, seen: 'submitted', data: data.replace('Lunch', 'Changed') }).queued, true)
      return current
    }
    assert.deepEqual(await completeCalendarDraft(identity, options, () => assert.fail()), { conflict: CHANGED }, state)
    assert.equal(store.pending().length, state === 'edit' ? 1 : 0)
  }
})
