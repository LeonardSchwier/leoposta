import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { after } from '../timers.js'
import { createJobs, MAX_INPUT_BYTES, runJob } from './jobs.js'

function fakeWorkers(behave) {
  const started = []
  const start = () => {
    const worker = Object.assign(new EventEmitter(), {
      ref() {}, unref() {}, terminated: false,
      terminate() { worker.terminated = true; return Promise.resolve(1) },
      postMessage: (message) => behave(worker, message, started.length)
    })
    started.push(worker)
    return worker
  }
  return { start, started }
}

const answer = (worker, message) => setImmediate(() => worker.emit('message', { value: message.name }))

test('a job that takes too long is given up, its worker is ended and the next job runs in a new one', async () => {
  const { start, started } = fakeWorkers((worker, message) => { if (message.name !== 'slow') answer(worker, message) })
  const run = createJobs({ timeoutMs: 30, start })
  const slow = run('slow', {})
  const next = run('next', {})
  await assert.rejects(slow, { code: 'smime_timeout', status: 503 })
  assert.equal(await next, 'next')
  assert.deepEqual(started.map((w) => w.terminated), [true, false])
})

test('a late answer of an ended worker does not reach the next job', async () => {
  const { start, started } = fakeWorkers((worker, message) => { if (message.name === 'next') after(20, () => worker.emit('message', { value: 'right' })) })
  const run = createJobs({ timeoutMs: 40, start })
  const slow = run('slow', {})
  const next = run('next', {})
  await assert.rejects(slow, { code: 'smime_timeout' })
  started[0].emit('message', { value: 'wrong' })
  assert.equal(await next, 'right')
})

test('a crash fails only its own job', async () => {
  const { start, started } = fakeWorkers((worker, message) => {
    if (message.name === 'crash') setImmediate(() => worker.emit('error', new Error('out of memory at 0x1')))
    else if (message.name === 'exit') setImmediate(() => worker.emit('exit', 1))
    else answer(worker, message)
  })
  const run = createJobs({ start })
  const [crash, first, exit, second] = await Promise.allSettled(['crash', 'first', 'exit', 'second'].map((name) => run(name, {})))
  assert.equal(crash.reason.code, 'smime_unreadable')
  assert.doesNotMatch(crash.reason.message, /memory/)
  assert.equal(first.value, 'first')
  assert.equal(exit.reason.code, 'smime_unreadable')
  assert.equal(second.value, 'second')
  assert.equal(started.length, 3)
})

test('too much input and too many jobs are refused before any work', async () => {
  const { start, started } = fakeWorkers(() => {})
  const run = createJobs({ timeoutMs: 20, start })
  await assert.rejects(run('big', { data: new Uint8Array(MAX_INPUT_BYTES + 1) }), { code: 'smime_too_large', status: 413 })
  assert.equal(started.length, 0)
  const jobs = Array.from({ length: 65 }, () => run('wait', {}).catch((err) => err.code))
  await assert.rejects(run('one more', {}), { code: 'smime_busy' })
  assert.ok((await Promise.all(jobs)).every((code) => code === 'smime_timeout'))
})

test('the real worker answers, reports only a code, and keeps working after damaged input', async () => {
  await assert.rejects(runJob('openCms', { cms: new Uint8Array([0x30, 0x80, 1, 2, 3]), own: [], authorities: [] }), { code: 'smime_unreadable' })
  await assert.rejects(runJob('importPkcs12', { file: new Uint8Array(20), password: 'secret-password', passphrase: 'secret-passphrase' }), (err) => {
    assert.equal(err.code, 'smime_bad_file')
    assert.doesNotMatch(JSON.stringify([err.message, err.stack]), /secret/)
    return true
  })
  assert.deepEqual(await runJob('unlock', { keys: ['AAAA'], passphrase: 'x' }), [null])
  await assert.rejects(runJob('noSuchJob', {}), { code: 'smime_unreadable' })
})
