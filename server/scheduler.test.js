import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pause } from './lib/timers.js'

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-sched-'))
process.env.LEOPOSTA_TOKEN = 'sched-test-token-0123456789abcdef'
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { state, SCHEDULED_FILE } = await import('./lib/state.js')
const { processScheduledMessages, recoverDeliveries } = await import('./routes/send.js')
const { deliveries, deliveryDeps } = await import('./lib/deliveries.js')

const past = () => new Date(Date.now() - 60_000).toISOString()
const queue = (id, extra = {}) => ({ id, status: 'pending', scheduled: past(), to: 'a@example.com', ...extra })
const tick = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => { state.scheduledMessages = [] })
after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }))

test('a send that outlives the 30 s tick is not sent a second time', async () => {
  const msg = queue('slow')
  state.scheduledMessages = [msg]
  let release
  const calls = []
  const slowSend = (m) => { calls.push(m.id); return new Promise((resolve) => { release = resolve }) }

  processScheduledMessages(slowSend)
  await tick()
  processScheduledMessages(slowSend)
  await tick()
  assert.deepEqual(calls, ['slow'], 'the in-flight message must not be dispatched again')
  assert.equal(msg.status, 'pending', 'on disk it stays pending until the send resolves')

  release('<id@example.com>')
  await tick()
  assert.equal(msg.status, 'sent')
  processScheduledMessages(slowSend)
  await tick()
  assert.deepEqual(calls, ['slow'], 'a sent message is never dispatched again')
})

test('a failed send is marked failed, released, and not retried automatically', async () => {
  const msg = queue('bad')
  state.scheduledMessages = [msg]
  const calls = []
  const failing = async (m) => { calls.push(m.id); throw new Error('smtp down') }
  const origError = console.error
  console.error = () => {}
  try {
    processScheduledMessages(failing)
    await tick()
    await tick()
    assert.equal(msg.status, 'failed')
    processScheduledMessages(failing)
    await tick()
    assert.deepEqual(calls, ['bad'])
  } finally {
    console.error = origError
  }
})

test('a sender that throws synchronously marks the message failed and releases it', async () => {
  const msg = queue('throws')
  state.scheduledMessages = [msg]
  const origError = console.error
  console.error = () => {}
  try {
    processScheduledMessages(() => { throw new Error('boom') })
    await tick()
    await tick()
    assert.equal(msg.status, 'failed')
  } finally {
    console.error = origError
  }
})

test('only due pending messages are dispatched', async () => {
  const future = queue('future', { scheduled: new Date(Date.now() + 3_600_000).toISOString() })
  const sent = queue('done', { status: 'sent' })
  const due = queue('due')
  state.scheduledMessages = [future, sent, due]
  const calls = []
  processScheduledMessages(async (m) => { calls.push(m.id) })
  await tick()
  assert.deepEqual(calls, ['due'])
})

const MIN = 60_000
const transientError = () => Object.assign(new Error('getaddrinfo EAI_AGAIN smtp.example.test'), { code: 'EDNS' })
const permanentError = () => Object.assign(new Error('550 5.1.1 no such user'), { responseCode: 550 })
const withFrom = (id, extra = {}) => queue(id, { from: { name: 'Erika Muster', address: 'erika@example.test' }, ...extra })
const quiet = async (fn) => {
  const origError = console.error
  console.error = () => {}
  try { return await fn() } finally { console.error = origError }
}
const readSaved = () => JSON.parse(fs.readFileSync(SCHEDULED_FILE, 'utf8'))

test('a transient failure keeps the message pending, records the attempt, and retries after the delay', async () => {
  const msg = withFrom('retry')
  state.scheduledMessages = [msg]
  let now = Date.now()
  const clock = () => now
  const calls = []
  let failing = true
  const send = async (m) => { calls.push(m.id); if (failing) throw transientError() }

  await quiet(async () => {
    processScheduledMessages(send, clock)
    await tick()
  })
  assert.equal(msg.status, 'pending', 'a connectivity error must not lose the mail')
  assert.equal(msg.attempts, 1)
  assert.match(msg.lastError, /EDNS: getaddrinfo EAI_AGAIN/)
  assert.equal(msg.nextAttemptAt, new Date(now + MIN).toISOString())

  now += MIN - 1
  processScheduledMessages(send, clock)
  await tick()
  assert.deepEqual(calls, ['retry'], 'not tried again before nextAttemptAt')

  now += 1
  failing = false
  processScheduledMessages(send, clock)
  await tick()
  assert.deepEqual(calls, ['retry', 'retry'])
  assert.equal(msg.status, 'sent')
  processScheduledMessages(send, clock)
  await tick()
  assert.equal(calls.length, 2, 'sent once it got through')
})

test('the retry delay counts from when the attempt failed, not from when the tick started', async () => {
  const msg = withFrom('slow-fail')
  state.scheduledMessages = [msg]
  let now = 1_000_000_000_000
  msg.scheduled = new Date(now - MIN).toISOString()
  const send = async () => { now += 90_000; throw transientError() }
  await quiet(async () => {
    processScheduledMessages(send, () => now)
    await tick()
  })
  assert.equal(msg.nextAttemptAt, new Date(now + MIN).toISOString())
})

test('a permanent failure is failed at once, keeps its reason, and is never retried', async () => {
  const msg = withFrom('refused')
  state.scheduledMessages = [msg]
  let now = Date.now()
  const calls = []
  const send = async (m) => { calls.push(m.id); throw permanentError() }
  await quiet(async () => {
    processScheduledMessages(send, () => now)
    await tick()
    now += 48 * 60 * MIN
    processScheduledMessages(send, () => now)
    await tick()
  })
  assert.deepEqual(calls, ['refused'])
  assert.equal(msg.status, 'failed')
  assert.equal(msg.attempts, 1)
  assert.match(msg.lastError, /550 5\.1\.1 no such user/)
  assert.equal('nextAttemptAt' in msg, false)
})

test('a mail that keeps failing for 24 hours is given up, and its retry time is removed', async () => {
  let now = Date.now()
  const msg = withFrom('gives-up', { scheduled: new Date(now).toISOString() })
  state.scheduledMessages = [msg]
  const calls = []
  const send = async (m) => { calls.push(m.id); throw transientError() }
  await quiet(async () => {
    processScheduledMessages(send, () => now)
    await tick()
    assert.equal(msg.status, 'pending')
    assert.ok(msg.nextAttemptAt)
    now += 24 * 60 * MIN - MIN
    processScheduledMessages(send, () => now)
    await tick()
  })
  assert.equal(calls.length, 2)
  assert.equal(msg.status, 'failed')
  assert.equal(msg.attempts, 2)
  assert.match(msg.lastError, /EDNS/)
  assert.equal('nextAttemptAt' in msg, false, 'the old retry time is removed')
  now += 2 * 24 * 60 * MIN
  processScheduledMessages(send, () => now)
  await tick()
  assert.equal(calls.length, 2, 'a failed mail stays failed')
})

test('a mail that was overdue at start-up (the server was off) gets its 24 hours from the first attempt', async () => {
  let now = Date.now()
  const msg = withFrom('overdue', { scheduled: new Date(now - 3 * 24 * 60 * MIN).toISOString() })
  state.scheduledMessages = [msg]
  let failing = true
  const calls = []
  const send = async (m) => { calls.push(m.id); if (failing) throw transientError() }
  await quiet(async () => {
    processScheduledMessages(send, () => now)
    await tick()
  })
  assert.equal(msg.status, 'pending', 'one blip at start-up must not lose a mail that is already days late')
  assert.equal(msg.firstAttemptAt, new Date(now).toISOString())
  now += 10 * 60 * MIN
  failing = false
  processScheduledMessages(send, () => now)
  await tick()
  assert.equal(msg.status, 'sent')
  assert.equal(calls.length, 2)
})

test('after a failure that may have come after the server got the mail it is not sent again; the user decides', async () => {
  let now = Date.now()
  const msg = withFrom('maybe-delivered', { text: 'Keep me', nextAttemptAt: past() })
  state.scheduledMessages = [msg]
  const calls = []
  const send = async (m) => { calls.push(m.messageId); throw Object.assign(new Error('Server closed the connection'), { code: 'ECONNECTION' }) }
  await quiet(async () => {
    for (let i = 0; i < 6; i += 1) {
      processScheduledMessages(send, () => now)
      await tick()
      now += 2 * 60 * MIN
    }
  })
  assert.equal(calls.length, 1)
  assert.equal(msg.status, 'unknown')
  assert.equal(msg.text, 'Keep me')
  assert.equal('nextAttemptAt' in msg, false)
  assert.match(msg.lastError, /may already have received this mail/)
  assert.deepEqual(deliveries().map((d) => [d.id, d.kind]), [['maybe-delivered', 'unknown']])
})

const withAccount = async (fn) => {
  const { accounts } = state
  const { sentHolds } = deliveryDeps
  state.accounts = [{ email: 'erika@example.test' }]
  try { return await fn() } finally { state.accounts = accounts; deliveryDeps.sentHolds = sentHolds }
}

test('a send the server stopped in the middle of is not repeated after the restart', () => withAccount(async () => {
  const started = withFrom('crashed', { accountId: 'erika@example.test' })
  state.scheduledMessages = [started]
  processScheduledMessages(() => new Promise(() => {}))
  await tick()
  const calls = []
  for (const [found, status] of [[false, 'unknown'], [true, 'sent']]) {
    state.scheduledMessages = readSaved()
    if (found) Object.assign(state.scheduledMessages[0], { status: 'pending', sendingAt: past() })
    const asked = []
    deliveryDeps.sentHolds = async (acct, id) => { asked.push([acct.email, id]); return found }
    await quiet(async () => {
      processScheduledMessages(async (m) => { calls.push(m.id) })
      await tick()
      await tick()
    })
    const [msg] = readSaved()
    assert.equal(msg.status, status)
    assert.equal('sendingAt' in msg, false)
    assert.deepEqual(asked, [['erika@example.test', msg.messageId]])
  }
  assert.deepEqual(calls, [])
}))

test('an unknown outcome is checked again when the Sent folder could not be read', () => withAccount(async () => {
  const msg = withFrom('later', { accountId: 'erika@example.test', status: 'unknown', messageId: '<x@example.test>', recheck: true })
  state.scheduledMessages = [msg]
  deliveryDeps.sentHolds = async () => { throw new Error('down') }
  await recoverDeliveries()
  assert.deepEqual([msg.status, msg.recheck], ['unknown', true])
  deliveryDeps.sentHolds = async () => true
  await recoverDeliveries()
  assert.equal(msg.status, 'sent')
  assert.deepEqual(deliveries(), [])
}))

test('a mail is not started when the start cannot be written down, and goes out once it can', async () => {
  const msg = withFrom('unrecorded')
  state.scheduledMessages = [msg]
  let now = Date.now()
  const calls = []
  const send = async (m) => { calls.push(m.id) }
  breakStateFile()
  try {
    await quiet(async () => { processScheduledMessages(send, () => now); await tick() })
  } finally {
    repairStateFile()
  }
  assert.deepEqual(calls, [])
  assert.deepEqual([msg.status, 'sendingAt' in msg], ['pending', false])
  assert.match(msg.lastError, /could not write/)
  now += MIN
  processScheduledMessages(send, () => now)
  await tick()
  assert.deepEqual(calls, ['unrecorded'])
  assert.equal(msg.status, 'sent')
})

test('a mail deleted while it waits for its next attempt is not sent', async () => {
  let now = Date.now()
  const msg = withFrom('deleted-while-waiting')
  state.scheduledMessages = [msg]
  const calls = []
  const send = async (m) => { calls.push(m.id); throw transientError() }
  await quiet(async () => {
    processScheduledMessages(send, () => now)
    await tick()
  })
  assert.equal(msg.status, 'pending')
  state.scheduledMessages.splice(0, 1)
  now += 5 * MIN
  processScheduledMessages(send, () => now)
  await tick()
  assert.deepEqual(calls, ['deleted-while-waiting'], 'only the first attempt happened')
})

test('attempts and the next try are saved, and a restarted server waits for them', async () => {
  const msg = withFrom('saved')
  state.scheduledMessages = [msg]
  const now = Date.now()
  await quiet(async () => {
    processScheduledMessages(async () => { throw transientError() }, () => now)
    await tick()
  })
  const [onDisk] = readSaved()
  assert.equal(onDisk.status, 'pending')
  assert.equal(onDisk.attempts, 1)
  assert.equal(onDisk.nextAttemptAt, new Date(now + MIN).toISOString())
  assert.match(onDisk.lastError, /EDNS/)

  state.scheduledMessages = readSaved()
  const calls = []
  processScheduledMessages(async (m) => { calls.push(m.id) }, () => now + MIN - 1)
  await tick()
  assert.deepEqual(calls, [], 'not before nextAttemptAt')
  processScheduledMessages(async (m) => { calls.push(m.id) }, () => now + MIN)
  await tick()
  assert.deepEqual(calls, ['saved'])
})

test('mail saved before this change, with none of the new fields, is sent when due', async () => {
  const legacy = { id: 'legacy', status: 'pending', scheduled: past(), to: 'a@example.com', subject: 'Old' }
  state.scheduledMessages = [legacy]
  const calls = []
  processScheduledMessages(async (m) => { calls.push(m.id) })
  await tick()
  assert.deepEqual(calls, ['legacy'])
  assert.equal(legacy.status, 'sent')
})

test('every attempt reuses one Message-ID, created before the first and saved with the mail', async () => {
  const msg = withFrom('stable-id')
  state.scheduledMessages = [msg]
  let now = Date.now()
  const seen = []
  let failing = true
  const send = async (m) => {
    seen.push(m.messageId)
    assert.deepEqual(readSaved().map((x) => x.messageId), [m.messageId], 'saved before the attempt, so a restart reuses it')
    if (failing) throw transientError()
  }
  await quiet(async () => {
    processScheduledMessages(send, () => now)
    await tick()
  })
  now += MIN
  failing = false
  processScheduledMessages(send, () => now)
  await tick()
  assert.equal(seen.length, 2)
  assert.match(seen[0], /^<[0-9a-f-]{36}@example\.test>$/)
  assert.equal(seen[0], seen[1])
  assert.equal(msg.status, 'sent')
})

test('a Message-ID the mail already has is kept', async () => {
  const msg = withFrom('has-id', { tracked: true, messageId: '<fixed@example.test>' })
  state.scheduledMessages = [msg]
  const seen = []
  processScheduledMessages(async (m) => { seen.push(m.messageId) })
  await tick()
  assert.deepEqual(seen, ['<fixed@example.test>'])
})

const breakStateFile = () => {
  fs.rmSync(SCHEDULED_FILE, { recursive: true, force: true })
  fs.mkdirSync(SCHEDULED_FILE)
}
const repairStateFile = () => fs.rmSync(SCHEDULED_FILE, { recursive: true, force: true })
const watchRejections = () => {
  const seen = []
  const onRejection = (reason) => seen.push(reason)
  process.on('unhandledRejection', onRejection)
  return { seen, stop: () => process.off('unhandledRejection', onRejection) }
}

test('a mail that was sent is not marked failed, and nothing is left unhandled, when saving fails', async () => {
  const msg = withFrom('sent-unsaved')
  state.scheduledMessages = [msg]
  const watch = watchRejections()
  const calls = []
  try {
    await quiet(async () => {
      processScheduledMessages(async (m) => { calls.push(m.id); breakStateFile() })
      await tick()
      await tick()
      assert.equal(msg.status, 'sent', 'the send succeeded, whatever the disk says')
      processScheduledMessages(async (m) => { calls.push(m.id) })
      await tick()
    })
    await pause(20)
  } finally {
    watch.stop()
    repairStateFile()
  }
  assert.deepEqual(calls, ['sent-unsaved'], 'not sent a second time by this process')
  assert.deepEqual(watch.seen, [], 'no unhandled rejection (it ends the server process)')
})

test('a failed attempt is still recorded in memory, and nothing is left unhandled, when saving fails', async () => {
  const msg = withFrom('failed-unsaved')
  state.scheduledMessages = [msg]
  const watch = watchRejections()
  const now = Date.now()
  try {
    await quiet(async () => {
      processScheduledMessages(async () => { breakStateFile(); throw transientError() }, () => now)
      await tick()
      await tick()
    })
    await pause(20)
  } finally {
    watch.stop()
    repairStateFile()
  }
  assert.equal(msg.status, 'pending')
  assert.equal(msg.attempts, 1)
  assert.equal(msg.nextAttemptAt, new Date(now + MIN).toISOString())
  assert.deepEqual(watch.seen, [])
})

test('a message deleted while its send is failing does not come back', async () => {
  const msg = withFrom('deleted')
  state.scheduledMessages = [msg]
  const send = async () => {
    state.scheduledMessages.splice(0, 1)
    throw transientError()
  }
  await quiet(async () => {
    processScheduledMessages(send)
    await tick()
  })
  assert.deepEqual(state.scheduledMessages, [])
  assert.deepEqual(readSaved(), [])
})

test('after an update, mail an older version may already have sent waits for the user; mail it surely did not send goes out', () => withAccount(async () => {
  const later = new Date(Date.now() + 3_600_000).toISOString()
  const old = (id, extra) => withFrom(id, { accountId: 'erika@example.test', messageId: `<${id}@example.test>`, ...extra })
  const retry = (id, lastError, nextAttemptAt = later) => old(id, { attempts: 1, nextAttemptAt, lastError })
  state.scheduledMessages = [
    retry('timeout', 'ETIMEDOUT: Timeout'), retry('closed', 'ECONNECTION: Connection closed unexpectedly'), retry('socket', 'ESOCKET: read ECONNRESET'),
    old('interrupted', {}), retry('second-try', 'EDNS: getaddrinfo ENOTFOUND smtp.example.test', past()),
    retry('refused', 'ESOCKET: connect ECONNREFUSED 127.0.0.1:587'), retry('dns', 'EDNS: getaddrinfo EAI_AGAIN smtp.example.test'), retry('greylisted', 'EENVELOPE: 451 try later'),
    withFrom('untouched', { accountId: 'erika@example.test' })
  ]
  const asked = []
  deliveryDeps.sentHolds = async (_acct, id) => { asked.push(id); return id === '<closed@example.test>' }
  const calls = []
  await quiet(async () => {
    processScheduledMessages(async (m) => { calls.push(m.id) })
    await tick()
    await tick()
  })
  const by = Object.fromEntries(state.scheduledMessages.map((m) => [m.id, m.status]))
  assert.deepEqual(by, { timeout: 'unknown', closed: 'sent', socket: 'unknown', interrupted: 'unknown', 'second-try': 'unknown', refused: 'pending', dns: 'pending', greylisted: 'pending', untouched: 'sent' })
  assert.deepEqual([calls, asked.length], [['untouched'], 5])
}))

test('a retry of this version, whose failure was known to be harmless, is not taken for an old one after a restart', async () => {
  const msg = withFrom('own-retry')
  state.scheduledMessages = [msg]
  const now = Date.now()
  await quiet(async () => {
    processScheduledMessages(async () => { throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', bodyStarted: false }) }, () => now)
    await tick()
  })
  state.scheduledMessages = readSaved()
  const calls = []
  processScheduledMessages(async (m) => { calls.push(m.id) }, () => now + MIN)
  await tick()
  assert.deepEqual(calls, ['own-retry'])
})
