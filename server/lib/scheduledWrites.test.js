import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduled-write-'))
process.env.LEOPOSTA_DATA_DIR = root
after(() => fs.rmSync(root, { recursive: true, force: true }))
const { state, SCHEDULED_FILE } = await import('./state.js')
const { default: router } = await import('../routes/send.js')
fs.mkdirSync(SCHEDULED_FILE)
const email = 'erika@example.test'
state.accounts = [{ email }]
const handler = (method, url) => router.stack.find(({ route }) => route?.path === url && route.methods[method]).route.stack.at(-1).handle
const response = () => ({
  status(code) { this.code = code; return this },
  json(value) { this.body = value }
})

for (const options of [{ undoDelay: 10 }, { scheduled: '2040-01-01T10:00:00Z' }]) {
  test('failed persistence leaves no deliverable message for ' + Object.keys(options)[0], async () => {
    state.scheduledMessages = []
    const res = response()
    await handler('post', '/send')({ body: { to: email, body: 'Example', ...options } }, res)
    assert.equal(res.code, 500)
    assert.deepEqual(state.scheduledMessages, [])
  })
}

test('failed cancellation keeps the pending message visible', () => {
  const msg = { id: 'pending', accountId: email, status: 'pending' }
  state.scheduledMessages = [msg]
  const res = response()
  handler('delete', '/scheduled/:id')({ params: { id: msg.id } }, res)
  assert.equal(res.code, 500)
  assert.deepEqual(state.scheduledMessages, [msg])
})
