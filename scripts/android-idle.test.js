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
