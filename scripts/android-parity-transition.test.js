import test from 'node:test'
import assert from 'node:assert/strict'
import { deviceTransitions, changePorts } from './android-parity-transition.js'

const signals = ['offline', 'online', 'offline again']

function session(count, action = async () => true) {
  const calls = []
  const run = name => async (...args) => {
    calls.push([name, ...args])
    return action()
  }
  const transitions = deviceTransitions(signals.slice(0, count), run('disconnect'), run('connect'))
  return { transitions, calls }
}

test('each acknowledgement waits for its own route change', async () => {
  const gates = signals.map(() => Promise.withResolvers())
  const { transitions, calls } = session(3, () => gates[calls.length - 1].promise)
  for (const [i, marker] of signals.entries()) {
    let settled = false
    const reply = transitions.change(marker).then(value => {
      settled = true
      return value
    })
    await new Promise(setImmediate)
    assert.equal(settled, false)
    gates[i].resolve(true)
    assert.equal(await reply, true)
  }
  assert.deepEqual(calls, [['disconnect'], ['connect'], ['disconnect']])
  assert.equal(await transitions.finish(), true)
  assert.equal(await transitions.finish(), true)
})

test('finish seals even a session without transitions', async () => {
  const { transitions, calls } = session(0)
  assert.equal(await transitions.finish(), true)
  assert.equal(await transitions.change('offline'), false)
  assert.equal(await transitions.finish(), true)
  assert.deepEqual(calls, [])
})

test('finish waits for the final pending action and retains its outcome', async () => {
  for (const success of [true, false]) {
    const gate = Promise.withResolvers()
    const { transitions, calls } = session(1, () => gate.promise)
    const change = transitions.change('offline')
    let settled = false
    const finish = transitions.finish().then(value => {
      settled = true
      return value
    })
    await new Promise(setImmediate)
    assert.equal(settled, false)
    gate.resolve(success)
    assert.equal(await change, success)
    assert.equal(await finish, success)
    assert.equal(await transitions.finish(), success)
    assert.deepEqual(calls, [['disconnect']])
  }
})

test('finish rejects incomplete sequences and prevents late completion', async () => {
  const { transitions, calls } = session(2)
  assert.equal(await transitions.change('offline'), true)
  assert.equal(await transitions.finish(), false)
  assert.equal(await transitions.change('online'), false)
  assert.equal(await transitions.finish(), false)
  assert.deepEqual(calls, [['disconnect']])
})

test('wrong, duplicate and extra markers permanently block the sequence', async () => {
  for (const [count, accepted, wrong] of [[3, 0, 'online'], [3, 1, 'offline'], [1, 1, 'online'], [0, 0, 'offline']]) {
    const { transitions, calls } = session(count)
    if (accepted) assert.equal(await transitions.change('offline'), true)
    assert.equal(await transitions.change(wrong), false)
    for (const marker of signals) assert.equal(await transitions.change(marker), false)
    assert.equal(await transitions.finish(), false)
    assert.deepEqual(calls, accepted ? [['disconnect']] : [])
  }
})

test('a concurrent marker is never queued behind an unfinished action', async () => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { transitions, calls } = session(3, () => {
    started.resolve()
    return gate.promise
  })
  const first = transitions.change('offline')
  await started.promise
  const overlap = transitions.change('online')
  gate.resolve(true)
  await first
  assert.equal(await overlap, false)
  assert.equal(await transitions.change('online'), false)
  assert.equal(await transitions.change('offline again'), false)
  assert.equal(await transitions.finish(), false)
  assert.deepEqual(calls, [['disconnect']])
})

test('failed and throwing actions are terminal even when the marker is repeated', async () => {
  for (const failure of [async () => false, async () => { throw Error('route unavailable') }]) {
    const { transitions, calls } = session(3, failure)
    for (const marker of ['offline', ...signals]) assert.equal(await transitions.change(marker), false)
    assert.equal(await transitions.finish(), false)
    assert.deepEqual(calls, [['disconnect']])
  }
})

test('inspection that outlives the device request cannot reopen a port or delay cleanup', async () => {
  const stop = new AbortController()
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const seen = []
  const inspect = async signal => {
    assert.equal(signal, stop.signal)
    started.resolve()
    await gate.promise
  }
  const session = deviceTransitions(['off', 'on'], async () => true,
    () => changePorts(stop.signal, ['one'], async port => { seen.push(port) }, inspect))
  assert.equal(await session.change('off'), true)
  let settled = false
  const result = session.change('on').then(value => {
    settled = true
    return value
  })
  await started.promise
  stop.abort()
  await new Promise(setImmediate)
  assert.equal(settled, true)
  assert.equal(await result, false)
  assert.equal(await session.finish(), false)
  gate.resolve()
  await new Promise(setImmediate)
  assert.deepEqual(seen, [])
})

test('abort waits for the current port update and prevents the next one', async () => {
  const stop = new AbortController()
  const gate = Promise.withResolvers()
  const seen = []
  const update = async port => {
    await gate.promise
    seen.push(port)
  }
  let settled = false
  const result = changePorts(stop.signal, ['one', 'two'], update).then(ok => {
    settled = true
    return ok
  })
  await new Promise(setImmediate)
  stop.abort()
  await new Promise(setImmediate)
  assert.equal(settled, false)
  gate.resolve()
  assert.equal(await result, false)
  assert.deepEqual(seen, ['one'])
  assert.equal(await changePorts(stop.signal, ['three'], update), false)
  assert.deepEqual(seen, ['one'])
})

test('server inspection precedes every restored route and failed checks keep all routes down', async () => {
  for (const fail of [true, false]) {
    const seen = []
    const update = async port => { seen.push(port) }
    const inspect = async () => {
      seen.push('check')
      if (fail) throw Error('mailbox changed')
    }
    const result = await changePorts(new AbortController().signal, ['mail', 'dav'], update, inspect)
    assert.equal(result, !fail)
    assert.deepEqual(seen, fail ? ['check'] : ['check', 'mail', 'dav'])
  }
})
