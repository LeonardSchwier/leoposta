import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { observeIdleDelivery } from './android-idle.js'

const run = '0123456789abcdef'
const ready = 'Activity stopped for IDLE ' + run + '\n'
const send = (stream, text) => stream.emit('data', Buffer.from(text))

function connection(proof) {
  const app = new EventEmitter()
  const provider = new EventEmitter()
  proof.watch(app, provider)
  return {
    request: () => { send(app, 'A12 ID'); send(app, 'LE\r\n') },
    accept: () => send(provider, '+ idling\r\n'),
    response: line => send(provider, line + '\r\n'),
    arrival: () => { send(provider, '* 2 EX'); send(provider, 'ISTS\r\n') },
    end: () => send(app, 'DONE\r\n'),
    eof: () => provider.emit('end'),
    close: () => app.emit('close')
  }
}

test('device mail waits for the stopped activity and the IDLE continuation in either order', async () => {
  for (const backgroundFirst of [true, false]) {
    let count = 0
    const proof = observeIdleDelivery(run, async () => { count++ })
    const session = connection(proof)
    if (backgroundFirst) proof.output(ready)
    session.request()
    await assert.rejects(proof.verify(), /background activity and active IMAP IDLE/)
    session.accept()
    if (!backgroundFirst) {
      proof.output('Activity stopped for IDLE fedcba9876543210\n')
      await assert.rejects(proof.verify(), /background activity and active IMAP IDLE/)
      proof.output(ready.slice(0, 9))
      proof.output(ready.slice(9))
    }
    proof.output(ready)
    session.arrival()
    session.end()
    await proof.verify()
    assert.equal(count, 1)
  }
})

test('old instrumentation and finished IDLE connections cannot supply notification evidence', async () => {
  for (const end of ['end', 'close']) {
    let count = 0
    const proof = observeIdleDelivery(run, async () => { count++ })
    const session = connection(proof)
    session.request()
    session.accept()
    proof.output('Credential retry and recreation passed ' + run + '\nOK (1 test)\n')
    await assert.rejects(proof.verify(), /background activity and active IMAP IDLE/)
    session[end]()
    proof.output(ready)
    session.arrival()
    await assert.rejects(proof.verify(), /background activity and active IMAP IDLE/)
    assert.equal(count, 0)
  }
})

test('mail requires a new EXISTS on the exact connection where the host initiated delivery', async () => {
  const proof = observeIdleDelivery(run, async () => {})
  const session = connection(proof)
  session.request()
  session.accept()
  session.arrival()
  proof.output(ready)
  const other = connection(proof)
  other.request()
  other.accept()
  other.arrival()
  session.end()
  session.arrival()
  await assert.rejects(proof.verify(), /EXISTS/)
})

test('a provider write error fails the device proof', async () => {
  const proof = observeIdleDelivery(run, async () => { throw Error('provider failed') })
  proof.output(ready)
  const session = connection(proof)
  session.request()
  session.accept()
  session.arrival()
  await assert.rejects(proof.verify(), /provider failed/)
})

test('a provider ending IDLE invalidates the proof even if the same socket remains open', async () => {
  for (const reason of ['A12 OK terminated', 'A12 NO not available', 'A12 BAD invalid', '* BYE logout', 'eof']) {
    for (const beforeDelivery of [true, false]) {
      const proof = observeIdleDelivery(run, async () => {})
      const session = connection(proof)
      session.request()
      session.accept()
      if (!beforeDelivery) proof.output(ready)
      if (reason === 'eof') session.eof()
      else session.response(reason)
      if (beforeDelivery) proof.output(ready)
      session.arrival()
      await assert.rejects(proof.verify(), beforeDelivery ? /active IMAP IDLE/ : /EXISTS/, reason)
    }
  }
})

test('only the outstanding IDLE command owns the continuation', async () => {
  const proof = observeIdleDelivery(run, async () => {})
  const session = connection(proof)
  session.request()
  session.response('A12 NO rejected')
  session.accept()
  proof.output(ready)
  await assert.rejects(proof.verify(), /active IMAP IDLE/)
  session.request()
  session.accept()
  session.response('X1 OK another command')
  session.arrival()
  await proof.verify()
})

class Loopback extends EventEmitter {
  destroyed = false
  remoteAddress = '127.0.0.1'

  destroy() {
    this.destroyed = true
    this.emit('close')
  }
}

const alerted = 'Private IDLE alert received ' + run + '\n'

function recovery(deliver = async () => {}) {
  let deliveries = 0
  let nextPort = 32000
  const proof = observeIdleDelivery(run, async () => { deliveries++; await deliver() }, { reconnect: true })
  function accept(port = nextPort++) {
    const raw = new Loopback()
    raw.remotePort = port
    proof.accept?.(raw)
    return raw
  }
  function secure(raw = accept()) {
    const client = new Loopback()
    client.remotePort = raw.remotePort
    const provider = new Loopback()
    proof.watch(client, provider)
    return {
      client, provider,
      request() { send(client, 'A12 ID'); send(client, 'LE\r\n') },
      acknowledge() { send(provider, '+ id'); send(provider, 'ling\r\n') },
      idle() { this.request(); this.acknowledge() },
      arrival() { send(provider, '* 2 EX'); send(provider, 'ISTS\r\n') },
      done() { send(client, 'DONE\r\n'); send(provider, 'A12 OK terminated\r\n') }
    }
  }
  function interrupt() {
    proof.output(ready)
    const first = secure()
    first.idle()
    return first
  }
  return { proof, accept, secure, interrupt, count: () => deliveries }
}

test('recovery interrupts an acknowledged background IDLE and waits for a new continuation', async () => {
  for (const backgroundFirst of [true, false]) {
    const s = recovery()
    const first = s.secure()
    const stop = () => { s.proof.output(ready.slice(0, 9)); s.proof.output(ready.slice(9)) }
    if (backgroundFirst) stop()
    first.request()
    assert.ok(!first.client.destroyed && !first.provider.destroyed)
    first.acknowledge()
    if (!backgroundFirst) {
      s.proof.output('Activity stopped for IDLE fedcba9876543210\n')
      assert.ok(!first.client.destroyed && !first.provider.destroyed)
      stop()
    }
    assert.ok(first.client.destroyed && first.provider.destroyed)
    assert.equal(s.count(), 0)
    const next = s.secure()
    next.request()
    assert.equal(s.count(), 0)
    next.acknowledge()
    assert.equal(s.count(), 1)
    first.provider.emit('end')
    next.arrival()
    next.done()
    next.idle()
    s.proof.output(alerted.slice(0, 7))
    s.proof.output(alerted.slice(7))
    next.client.destroy()
    s.secure().idle()
    await s.proof.verify()
    assert.equal(s.count(), 1)
  }
})

test('old and parallel TCP connections cannot qualify by finishing TLS or entering IDLE later', async () => {
  for (const delayed of [true, false]) {
    const s = recovery()
    const tcp = s.accept()
    const early = delayed ? null : s.secure(tcp)
    s.interrupt()
    const other = early ?? s.secure(tcp)
    other.idle()
    other.arrival()
    assert.equal(s.count(), 0)
    await assert.rejects(s.proof.verify(), /new connection/)
  }
})

test('a late handshake must leave IDLE before a replacement session can prove delivery', async () => {
  for (const overlap of [true, false]) {
    const s = recovery()
    const delayed = s.accept()
    s.interrupt()
    const old = s.secure(delayed)
    old.idle()
    if (!overlap) old.done()
    const next = s.secure()
    next.idle()
    next.arrival()
    s.proof.output(alerted)
    if (overlap) await assert.rejects(s.proof.verify(), /alert/)
    else await s.proof.verify()
  }
})

test('a late close of an earlier connection cannot forget a reused loopback port', async () => {
  const s = recovery()
  const old = s.accept()
  const first = s.secure(old)
  s.proof.output(ready)
  first.idle()
  const tcp = s.accept(old.remotePort)
  old.destroy()
  const next = s.secure(tcp)
  next.idle()
  next.arrival()
  s.proof.output(alerted)
  await s.proof.verify()
  assert.equal(s.count(), 1)
})

test('a count before the continuation, on a different socket or after DONE cannot confirm recovery', async () => {
  for (const wrong of ['early', 'old', 'done', 'count']) {
    const s = recovery()
    const old = s.interrupt()
    const replacement = s.secure()
    replacement.request()
    if (wrong === 'early') replacement.arrival()
    replacement.acknowledge()
    if (wrong === 'old') old.arrival()
    if (wrong === 'done') { replacement.done(); replacement.arrival() }
    if (wrong === 'count') send(replacement.provider, '* 1 EXISTS\r\n* 3 EXISTS\r\n')
    s.proof.output(alerted)
    await assert.rejects(s.proof.verify(), /EXISTS/, wrong)
  }
})

test('the private alert must follow the replacement EXISTS while that transport is still active', async () => {
  for (const wrong of ['missing', 'wrong run', 'early', 'closed', 'ended', 'bye', 'other IDLE']) {
    const s = recovery()
    s.interrupt()
    const next = s.secure()
    next.idle()
    if (wrong === 'early') s.proof.output(alerted)
    next.arrival()
    if (wrong === 'closed') next.client.destroy()
    if (wrong === 'ended') next.provider.emit('end')
    if (wrong === 'bye') send(next.provider, '* BYE logout\r\n')
    if (wrong === 'other IDLE') s.secure().idle()
    if (wrong === 'wrong run') s.proof.output('Private IDLE alert received fedcba9876543210\n')
    else if (!['early', 'missing'].includes(wrong)) s.proof.output(alerted)
    await assert.rejects(s.proof.verify(), /alert/, wrong)
    assert.equal(s.count(), 1)
  }
})

test('failure to write after reconnect stays visible even if the notification arrives', async () => {
  const s = recovery(async () => { throw Error('recovery delivery failed') })
  s.interrupt()
  assert.equal(s.count(), 0)
  const next = s.secure()
  next.idle()
  next.arrival()
  s.proof.output(alerted)
  s.secure().idle()
  await assert.rejects(s.proof.verify(), /recovery delivery failed/)
  assert.equal(s.count(), 1)
})

test('recovery refuses a missing or ambiguous loopback transport at TLS setup', () => {
  const s = recovery()
  const raw = s.accept()
  assert.throws(() => s.accept(raw.remotePort), /loopback/)
  raw.destroy()
  assert.throws(() => s.secure(raw), /loopback/)
  const stream = s.secure().client
  assert.throws(() => s.proof.watch(stream, new Loopback()), /loopback/)
  for (const remoteAddress of ['192.0.2.1', undefined]) {
    const other = new Loopback()
    other.remoteAddress = remoteAddress
    other.remotePort = 32231
    assert.throws(() => s.proof.accept(other), /loopback/)
  }
})
