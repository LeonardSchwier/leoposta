import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createNewMailWatcher } from './lib/newMail.js'

const ACCT = { email: 'erika@example.test' }
const OTHER = { email: 'max@example.test' }

function server() {
  const boxes = new Map()
  const box = (email, folder) => {
    const key = `${email}/${folder}`
    if (!boxes.has(key)) boxes.set(key, { uidValidity: 1, next: 1, messages: [] })
    return boxes.get(key)
  }
  const broken = new Set()
  const dropped = new Set()
  const hanging = new Set()
  const refused = new Set()
  const hooks = { onOpen: null }
  const seen = new Set()
  const clients = []
  const connect = (acct) => {
    const client = {
      usable: false,
      closed: false,
      async connect() {
        if (refused.has(acct.email)) throw Object.assign(new Error('login refused'), { authenticationFailed: true })
        if (broken.has(acct.email)) throw new Error('unreachable')
        if (hanging.has(acct.email)) await new Promise(() => {})
        this.usable = true
      },
      async getMailboxLock(folder, options) {
        assert.equal(options?.readOnly, true)
        if (broken.has(`${acct.email}/${folder}`)) throw new Error('no such folder')
        hooks.onOpen?.(folder)
        const b = box(acct.email, folder)
        if (this.current !== b || this.mailbox.uidValidity !== b.uidValidity) {
          this.current = b
          this.mailbox = { uidValidity: b.uidValidity, exists: b.messages.length }
        }
        return { release() { seen.add(acct.email) } }
      },
      async noop() {
        if (dropped.delete(acct.email)) {
          this.usable = false
          this.mailbox = false
          this.current = null
          return
        }
        if (this.current) this.mailbox.exists = this.current.messages.length
      },
      async *fetch(range) {
        const all = this.current.messages
        const from = range === '*' ? Infinity : Number(range.split(':')[0])
        const hits = all.filter((m) => m.uid >= from)
        for (const m of hits.length ? hits : all.slice(-1)) {
          yield { uid: m.uid, flags: new Set(m.seen ? ['\\Seen'] : []), envelope: { subject: m.subject, from: [{ name: m.from, address: 'a@example.test' }] } }
        }
      },
      close() { this.usable = false; this.closed = true },
      async logout() { this.close() }
    }
    clients.push(client)
    return client
  }
  const deliver = (acct, folder, subject, extra = {}) => {
    const b = box(acct.email, folder)
    b.messages.push({ uid: b.next++, subject, from: 'Anna', ...extra })
  }
  return Object.assign(hooks, { box, broken, refused, dropped, hanging, seen, clients, connect, deliver })
}

const until = async (done) => { while (!done()) await new Promise((resolve) => setImmediate(resolve)) }

const open = []
afterEach(() => open.splice(0).forEach((stop) => stop()))

function setup({ accounts = [ACCT], settings = { enabled: true, folders: {} }, locked = () => false, interval = 3_600_000 } = {}) {
  const mail = server()
  const config = { accounts, settings }
  const events = []
  const clock = { at: 0 }
  const watcher = createNewMailWatcher({
    accounts: () => config.accounts,
    settings: () => config.settings,
    isLocked: locked,
    connect: mail.connect,
    intervalMs: interval,
    now: () => clock.at,
    log: () => {}
  })
  const listen = () => {
    const stop = watcher.subscribe((e) => events.push(e))
    open.push(stop)
    return stop
  }
  return { mail, config, watcher, events, listen, clock }
}

const subjects = (events) => events.flatMap((e) => e.messages.map((m) => m.subject))

test('mail that was there when watching started is not announced; mail that arrives afterwards is', async () => {
  const { mail, watcher, events, listen } = setup()
  mail.deliver(ACCT, 'INBOX', 'old')
  const stop = listen()
  await watcher.check()
  assert.deepEqual(events, [])
  mail.deliver(ACCT, 'INBOX', 'fresh')
  await watcher.check()
  assert.deepEqual(events, [{ account: ACCT.email, folder: 'INBOX', count: 1, messages: [{ uid: 2, from: 'Anna', subject: 'fresh' }] }])
  await watcher.check()
  assert.equal(events.length, 1)
  stop()
})

test('the first mail of an empty folder is announced', async () => {
  const { mail, watcher, events, listen } = setup()
  const stop = listen()
  await watcher.check()
  mail.deliver(ACCT, 'INBOX', 'first')
  await watcher.check()
  assert.deepEqual(subjects(events), ['first'])
  stop()
})

test('read mail is not announced', async () => {
  const { mail, watcher, events, listen } = setup()
  const stop = listen()
  await watcher.check()
  mail.deliver(ACCT, 'INBOX', 'seen already', { seen: true })
  await watcher.check()
  assert.deepEqual(events, [])
  stop()
})

test('a burst carries the full count but at most three messages', async () => {
  const { mail, watcher, events, listen } = setup()
  const stop = listen()
  await watcher.check()
  for (const s of ['a', 'b', 'c', 'd', 'e']) mail.deliver(ACCT, 'INBOX', s)
  await watcher.check()
  assert.equal(events[0].count, 5)
  assert.deepEqual(subjects(events), ['c', 'd', 'e'])
  stop()
})

test('a changed UIDVALIDITY records the position again without announcing', async () => {
  const { mail, watcher, events, listen } = setup()
  const stop = listen()
  mail.deliver(ACCT, 'INBOX', 'old')
  await watcher.check()
  mail.box(ACCT.email, 'INBOX').uidValidity = 2
  mail.deliver(ACCT, 'INBOX', 'renumbered')
  await watcher.check()
  assert.deepEqual(events, [])
  stop()
})

test('only the chosen folders of each account are watched, INBOX when nothing was chosen', async () => {
  const { mail, watcher, events, listen } = setup({ accounts: [ACCT, OTHER], settings: { enabled: true, folders: { [ACCT.email]: ['Work'] } } })
  const stop = listen()
  await watcher.check()
  mail.deliver(ACCT, 'INBOX', 'not chosen')
  mail.deliver(ACCT, 'Work', 'chosen')
  mail.deliver(OTHER, 'INBOX', 'default')
  await watcher.check()
  assert.deepEqual(subjects(events).sort(), ['chosen', 'default'])
  stop()
})

test('switched off it connects to nothing, and switching on announces no old mail', async () => {
  const { mail, config, watcher, events, listen } = setup()
  const stop = listen()
  await watcher.check()
  config.settings = { enabled: false, folders: {} }
  mail.deliver(ACCT, 'INBOX', 'while off')
  await watcher.check()
  assert.ok(mail.clients.every((c) => c.closed))
  config.settings = { enabled: true, folders: {} }
  await watcher.check()
  assert.deepEqual(events, [])
  stop()
})

test('locked accounts are left alone and a failing account or folder does not stop the others', async () => {
  const locked = { email: 'locked@example.test' }
  const { mail, watcher, events, listen } = setup({
    accounts: [locked, OTHER, ACCT],
    settings: { enabled: true, folders: { [ACCT.email]: ['Gone', 'INBOX'] } },
    locked: (a) => a === locked
  })
  mail.broken.add(OTHER.email)
  mail.broken.add(`${ACCT.email}/Gone`)
  const stop = listen()
  await watcher.check()
  mail.deliver(ACCT, 'INBOX', 'arrives')
  mail.deliver(locked, 'INBOX', 'never')
  await watcher.check()
  assert.deepEqual(subjects(events), ['arrives'])
  stop()
})

test('without a listener nothing is checked, and the last listener leaving closes the connections', async () => {
  const { mail, watcher, listen } = setup()
  await watcher.check()
  assert.equal(mail.clients.length, 0)
  const stop = listen()
  await watcher.check()
  stop()
  assert.ok(mail.clients.every((c) => c.closed))
})

test('mail that arrived while nobody listened is announced when a listener returns', async () => {
  const { mail, watcher, events, listen } = setup()
  const first = listen()
  await watcher.check()
  first()
  mail.deliver(ACCT, 'INBOX', 'during the reload')
  const second = listen()
  await watcher.check()
  assert.deepEqual(subjects(events), ['during the reload'])
  second()
})

test('a connection that dies during a check loses no mail', async () => {
  const { mail, watcher, events, listen } = setup()
  listen()
  await watcher.check()
  mail.deliver(ACCT, 'INBOX', 'while asleep')
  mail.dropped.add(ACCT.email)
  await watcher.check()
  await watcher.check()
  assert.deepEqual(subjects(events), ['while asleep'])
})

test('a changed account gets a new connection and starts over; a removed one is disconnected', async () => {
  const { mail, config, watcher, events, listen } = setup()
  listen()
  await watcher.check()
  config.accounts = [{ ...ACCT, imapHost: 'other.example.test' }]
  mail.deliver(ACCT, 'INBOX', 'on the new server already')
  await watcher.check()
  assert.equal(mail.clients.length, 2)
  assert.equal(mail.clients[0].closed, true)
  assert.deepEqual(events, [])
  config.accounts = []
  await watcher.check()
  assert.equal(mail.clients[1].closed, true)
})

test('switching off, or unticking a folder, forgets the position even when no check ran in between', async () => {
  const { mail, config, watcher, events, listen } = setup()
  listen()
  await watcher.check()
  config.settings = { enabled: false, folders: {} }
  watcher.settingsChanged()
  mail.deliver(ACCT, 'INBOX', 'while off')
  config.settings = { enabled: true, folders: {} }
  watcher.settingsChanged()
  await watcher.check()
  config.settings = { enabled: true, folders: { [ACCT.email]: [] } }
  watcher.settingsChanged()
  mail.deliver(ACCT, 'INBOX', 'while unticked')
  config.settings = { enabled: true, folders: {} }
  watcher.settingsChanged()
  await watcher.check()
  assert.deepEqual(events, [])
})

async function attemptsInAnHour({ mail, watcher, clock }) {
  const times = []
  for (let second = 0; second < 3600; second += 5) {
    clock.at = second * 1000
    const before = mail.clients.length
    await watcher.check()
    if (mail.clients.length > before) times.push(second)
  }
  return times
}

test('a refused login is retried ever more rarely, however often a check is asked for', async () => {
  const run = setup({ interval: 60_000 })
  run.mail.refused.add(ACCT.email)
  run.listen()
  const times = await attemptsInAnHour(run)
  assert.ok(times.length <= 8, `${times.length} attempts`)
})

test('an unreachable server is retried within five minutes', async () => {
  const run = setup({ interval: 60_000 })
  run.mail.broken.add(ACCT.email)
  run.listen()
  const times = await attemptsInAnHour(run)
  const gaps = times.slice(1).map((t, i) => t - times[i])
  assert.ok(Math.max(...gaps) <= 300, `longest wait ${Math.max(...gaps)} s`)
})

test('a folder unticked while a check runs does not keep its position', async () => {
  const { mail, config, watcher, events, listen } = setup({ settings: { enabled: true, folders: { [ACCT.email]: ['INBOX', 'Work'] } } })
  mail.onOpen = (folder) => {
    if (folder !== 'INBOX') return
    mail.onOpen = null
    config.settings = { enabled: true, folders: { [ACCT.email]: ['INBOX'] } }
    watcher.settingsChanged()
  }
  listen()
  await watcher.check()
  mail.deliver(ACCT, 'Work', 'while unticked')
  config.settings = { enabled: true, folders: { [ACCT.email]: ['INBOX', 'Work'] } }
  watcher.settingsChanged()
  await watcher.check()
  assert.deepEqual(events, [])
})

test('an account that hangs does not hold up the others', async () => {
  const { mail, watcher, events, listen } = setup({ accounts: [OTHER, ACCT] })
  mail.hanging.add(OTHER.email)
  listen()
  await until(() => mail.seen.has(ACCT.email))
  mail.deliver(ACCT, 'INBOX', 'arrives')
  watcher.check()
  await until(() => events.length > 0)
  assert.deepEqual(subjects(events), ['arrives'])
})
