import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'

test('stack teardown finishes when the parent has not yet reaped the stopped sink', { skip: process.platform !== 'linux' }, async () => {
  const sink = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdout.write("ready")', 'smtp-sink.mjs'])
  const closed = once(sink, 'close')
  const sid = String(sink.pid)
  const state = `.e2e-real/stack-${sid}`
  let created = false
  try {
    await once(sink.stdout, 'data')
    mkdirSync('.e2e-real', { recursive: true })
    mkdirSync(state)
    created = true
    writeFileSync(`${state}/smtp.pid`, sid)
    const result = spawnSync('bash', ['tests/stack/stack.sh', 'stop-smtp'], {
      env: { ...process.env, E2E_STACK_ID: sid }, timeout: 5000, stdio: 'ignore',
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0)
    assert.equal((await closed)[1], 'SIGTERM')
  } finally {
    sink.kill()
    if (created) {
      rmSync(`${state}/smtp.pid`, { force: true })
      rmdirSync(state)
    }
  }
})
