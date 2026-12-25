import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { createNewMailRouter } from './routes/newMail.js'

const servers = []
after(() => servers.forEach((s) => { s.closeAllConnections(); s.close() }))

async function app() {
  const stored = {}
  const listeners = new Set()
  let checks = 0
  const watcher = {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    async check() { checks++ },
    settingsChanged() {}
  }
  const router = createNewMailRouter({ watcher, read: () => stored.newMail ?? null, write: (v) => { stored.newMail = v } })
  const server = express().use(express.json()).use('/api', router).listen(0, '127.0.0.1')
  servers.push(server)
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}/api/new-mail`
  const put = (body) => fetch(`${base}/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { base, put, stored, listeners, checks: () => checks }
}

test('notifications are off until switched on', async () => {
  const { base } = await app()
  assert.deepEqual(await (await fetch(`${base}/settings`)).json(), { enabled: false, folders: {} })
})

test('saved settings are returned and the watcher checks at once', async () => {
  const { base, put, checks } = await app()
  const settings = { enabled: true, folders: { 'erika@example.test': ['INBOX', 'Work'] } }
  assert.equal((await put(settings)).status, 200)
  assert.deepEqual(await (await fetch(`${base}/settings`)).json(), settings)
  assert.equal(checks(), 1)
})

test('malformed settings are refused and nothing is stored', async () => {
  const { put, stored } = await app()
  for (const body of [{}, { enabled: 'yes', folders: {} }, { enabled: true, folders: [] }, { enabled: true, folders: { a: 'INBOX' } }, { enabled: true, folders: { a: [1] } }, { enabled: true, folders: { a: [''] } }]) {
    assert.equal((await put(body)).status, 400, JSON.stringify(body))
  }
  assert.equal(stored.newMail, undefined)
})

test('the stream delivers events and stops listening when the page goes away', async () => {
  const { base, listeners } = await app()
  const abort = new AbortController()
  const res = await fetch(`${base}/stream`, { signal: abort.signal })
  assert.equal(res.headers.get('content-type'), 'text/event-stream')
  const reader = res.body.getReader()
  let text = ''
  const readUntil = async (mark) => { while (!text.includes(mark)) text += new TextDecoder().decode((await reader.read()).value) }
  await readUntil('event: ready')
  for (const fn of listeners) fn({ account: 'erika@example.test', folder: 'INBOX', count: 1, messages: [] })
  await readUntil('event: new-mail')
  await readUntil('"folder":"INBOX"')
  abort.abort()
  while (listeners.size > 0) await new Promise((resolve) => setImmediate(resolve))
})

test('a page can ask for a check', async () => {
  const { base, checks } = await app()
  assert.equal((await fetch(`${base}/check`, { method: 'POST' })).status, 202)
  assert.equal(checks(), 1)
})
