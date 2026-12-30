import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const STATE_URL = pathToFileURL(path.join(import.meta.dirname, 'lib', 'state.js')).href
const EMAIL = 'erika@example.test'
const stored = { id: 'acct-1', email: EMAIL, imapPass: 'imap-plain', smtpPass: 'smtp-plain', davPass: 'dav-plain' }

const made = []
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

function dataDir(accounts = [stored]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-secretstate-'))
  made.push(dir)
  fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify(accounts), { mode: 0o600 })
  return dir
}

function boot(dir, { then = '', env = {} } = {}) {
  const code = `
    const m = await import(${JSON.stringify(STATE_URL)})
    ${then}
    process.stdout.write(JSON.stringify({ accounts: m.state.accounts, locked: m.lockedPasswords() }))
  `
  const base = { ...process.env, LEOPOSTA_DATA_DIR: dir, LEOPOSTA_TOKEN: 'test-token', LEOPOSTA_KEYRING: 'off' }
  delete base.LEOPOSTA_SECRET_KEY
  delete base.LEOPOSTA_IMAP_PASS
  delete base.LEOPOSTA_SMTP_PASS
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...base, ...env }, encoding: 'utf8', timeout: 30000 })
  assert.equal(run.status, 0, run.stderr.slice(0, 600))
  return JSON.parse(run.stdout)
}

const onDisk = (dir) => fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8')
const loseKey = (dir) => fs.rmSync(path.join(dir, 'secret.key'))

test('plain passwords are sealed at start; the server still holds them', () => {
  const dir = dataDir()
  const { accounts, locked } = boot(dir)
  assert.equal(accounts[0].imapPass, 'imap-plain')
  assert.equal(accounts[0].davPass, 'dav-plain')
  assert.deepEqual(locked, [])
  assert.doesNotMatch(onDisk(dir), /imap-plain|smtp-plain|dav-plain/)
  assert.equal(boot(dir).accounts[0].smtpPass, 'smtp-plain')
})

test('a new account and a changed password are never written plain', () => {
  const dir = dataDir([])
  boot(dir, { then: `m.addAccount({ email: ${JSON.stringify(EMAIL)}, imapPass: 'added-secret' }); m.updateAccount(${JSON.stringify(EMAIL)}, { smtpPass: 'changed-secret' })` })
  assert.doesNotMatch(onDisk(dir), /added-secret|changed-secret/)
  const { accounts } = boot(dir)
  assert.equal(accounts[0].imapPass, 'added-secret')
  assert.equal(accounts[0].smtpPass, 'changed-secret')
})

test('without the key the sealed values survive other changes and come back with the key', () => {
  const dir = dataDir()
  boot(dir)
  const key = fs.readFileSync(path.join(dir, 'secret.key'))
  loseKey(dir)
  const locked = boot(dir, { then: `m.updateAccount(${JSON.stringify(EMAIL)}, { name: 'Renamed' })` })
  assert.deepEqual(locked.locked, [EMAIL])
  assert.equal(locked.accounts[0].imapPass, undefined)
  fs.writeFileSync(path.join(dir, 'secret.key'), key, { mode: 0o600 })
  const back = boot(dir)
  assert.equal(back.accounts[0].imapPass, 'imap-plain')
  assert.equal(back.accounts[0].name, 'Renamed')
})

test('only an account whose mail password cannot be read counts as locked for reading mail', () => {
  const dir = dataDir()
  boot(dir)
  loseKey(dir)
  const then = `m.state.accounts.forEach((a) => { a.name = String(m.isMailLocked(a)) })`
  assert.equal(boot(dir, { then }).accounts[0].name, 'true')
  const typed = `m.updateAccount(${JSON.stringify(EMAIL)}, { imapPass: 'new-imap' }); ${then}`
  assert.equal(boot(dir, { then: typed }).accounts[0].name, 'false')
})

test('a due send waits without consuming attempts until its own SMTP password is back', () => {
  const dir = dataDir()
  boot(dir)
  loseKey(dir)
  boot(dir, { then: `
    const assert = (await import('node:assert/strict')).default
    const { processScheduledMessages } = await import(new URL('../routes/send.js', ${JSON.stringify(STATE_URL)}))
    const email = m.state.accounts[0].email
    const msg = { id: 'later', accountId: email.toUpperCase(), status: 'pending', tracked: true, scheduled: new Date(0).toISOString(), attempts: 2 }
    const legacy = { ...msg, accountId: undefined, id: 'legacy' }
    const other = { ...msg, accountId: 'other@example.test', id: 'other' }
    m.state.accounts.push({ email: other.accountId, id: 'other', smtpPass: 'available' })
    m.state.scheduledMessages = [msg, legacy, other]
    const calls = []
    const send = async (item) => { calls.push(item.id); return { messageId: item.id } }
    console.log = () => {}
    processScheduledMessages(send)
    await new Promise(setImmediate)
    assert.deepEqual(calls, ['other'])
    assert.equal(msg.status, 'pending')
    assert.equal(msg.attempts, 2)
    assert.equal(msg.sendingAt, undefined)
    m.updateAccount(email, { smtpPass: 'available' })
    processScheduledMessages(send)
    await new Promise(setImmediate)
    assert.deepEqual(calls, ['other', 'later', 'legacy'])
    assert.equal(msg.status, 'sent')
  ` })
})

test('locked mail never starts a client and a separate DAV password can be recovered independently', () => {
  const dir = dataDir()
  boot(dir)
  loseKey(dir)
  boot(dir, { then: `
    const assert = (await import('node:assert/strict')).default
    const { createImapClient, createSmtpTransporter } = await import(new URL('imap.js', ${JSON.stringify(STATE_URL)}))
    const { isUnreachable } = await import(new URL('offline/read.js', ${JSON.stringify(STATE_URL)}))
    const a = m.state.accounts[0]
    assert.throws(() => createImapClient(a), (err) => isUnreachable(err) && /locked/.test(err.message))
    assert.throws(() => createSmtpTransporter(a), /locked/)
    m.updateAccount(a.email, { davPass: 'available' })
    assert.equal(m.isMailLocked(m.state.accounts[0]), true)
    assert.equal(m.isDavLocked(m.state.accounts[0]), false)
  ` })
})

test('DAV and offline sends wait for their own passwords even when IMAP has been restored', () => {
  const dir = dataDir([{ ...stored, davUrl: 'https://dav.example.test/' }])
  boot(dir)
  loseKey(dir)
  boot(dir, { then: `
    const assert = (await import('node:assert/strict')).default
    const { createManager } = await import(new URL('offline/manager.js', ${JSON.stringify(STATE_URL)}))
    const { openStore } = await import(new URL('offline/store.js', ${JSON.stringify(STATE_URL)}))
    const { sendDeps, queueSend } = await import(new URL('offline/sendOps.js', ${JSON.stringify(STATE_URL)}))
    const email = m.state.accounts[0].email
    m.updateAccount(email, { imapPass: 'available' })
    const store = openStore(m.DATA_DIR + '/offline/acct-1')
    store.enqueue({ kind: 'dav-put', folder: '/cal/', uid: 0, payload: { type: 'calendar', href: '/cal/n.ics', uid: 'n', data: 'calendar', create: true } })
    queueSend(store, { messageData: { to: ['reader@example.test'], text: 'Offline', messageId: '<one@example.test>' } })
    store.close()
    const calls = []
    sendDeps.transporter = () => { calls.push('send'); throw new Error('unexpected send') }
    const dav = {
      request: async (method) => { calls.push(method); return { body: '', headers: { etag: '"ok"' } } },
      resolveBase: async () => ({ basePath: '/' })
    }
    const manager = createManager({ dataDir: m.DATA_DIR, accounts: () => m.state.accounts, dav,
      makeClient: () => ({ connect: async () => {}, list: async () => [] }) })
    await manager.syncNow(email)
    await manager.setPaused(email, true)
    await manager.syncNow(email)
    assert.deepEqual(calls, [])
    const queued = () => manager.withCopy(m.state.accounts[0], (s) => s.pending().map((o) => [o.kind, o.attempts]))
    assert.deepEqual(await queued(), [['dav-put', 0], ['send', 0]])
    m.updateAccount(email, { davPass: 'available' })
    await manager.syncNow(email)
    assert.deepEqual(calls, ['PUT'])
    assert.deepEqual(await queued(), [['send', 0]])
    manager.stop()
  ` })
})

test('DAV using a shared password waits for IMAP to unlock', () => {
  const dir = dataDir([{ ...stored, davPass: undefined }])
  boot(dir)
  loseKey(dir)
  boot(dir, { then: `
    const assert = (await import('node:assert/strict')).default
    assert.equal(m.isDavLocked(m.state.accounts[0]), true)
    m.updateAccount(m.state.accounts[0].email, { imapPass: 'available' })
    assert.equal(m.isDavLocked(m.state.accounts[0]), false)
  ` })
})

test('typing the passwords again replaces the locked values', () => {
  const dir = dataDir()
  boot(dir)
  loseKey(dir)
  const after = boot(dir, { then: `m.updateAccount(${JSON.stringify(EMAIL)}, { imapPass: 'new-imap', smtpPass: 'new-smtp', davPass: 'new-dav' })` })
  assert.deepEqual(after.locked, [])
  assert.equal(boot(dir).accounts[0].davPass, 'new-dav')
})

test('a password from the environment is used after a restart and is not written', () => {
  const dir = dataDir([{ id: 'acct-1', email: EMAIL }])
  const env = { LEOPOSTA_IMAP_PASS: 'from-env-imap', LEOPOSTA_SMTP_PASS: 'from-env-smtp' }
  const { accounts } = boot(dir, { env, then: `m.saveAccounts()` })
  assert.equal(accounts[0].imapPass, 'from-env-imap')
  assert.equal(accounts[0].smtpPass, 'from-env-smtp')
  assert.doesNotMatch(onDisk(dir), /from-env|enc:v1/)
})

test('a start with passwords in the environment keeps the stored ones for later starts', () => {
  const dir = dataDir()
  boot(dir, { env: { LEOPOSTA_IMAP_PASS: 'from-env-imap', LEOPOSTA_SMTP_PASS: 'from-env-smtp' } })
  const { accounts } = boot(dir)
  assert.equal(accounts[0].imapPass, 'imap-plain')
  assert.equal(accounts[0].smtpPass, 'smtp-plain')
})

test('a second account with the same id does not take the locked passwords of the first', () => {
  const dir = dataDir()
  boot(dir)
  const key = fs.readFileSync(path.join(dir, 'secret.key'))
  loseKey(dir)
  const added = boot(dir, { then: `m.addAccount({ id: 'acct-1', email: 'max@example.test', imapPass: 'other' }); m.removeAccount('max@example.test')` })
  assert.deepEqual(added.locked, [EMAIL])
  fs.writeFileSync(path.join(dir, 'secret.key'), key, { mode: 0o600 })
  assert.equal(boot(dir).accounts[0].imapPass, 'imap-plain')
})

test('a legacy account is kept when its password cannot be sealed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-secretstate-'))
  made.push(dir)
  fs.writeFileSync(path.join(dir, 'account.json'), JSON.stringify({ email: EMAIL, imapPass: 'legacy-plain' }), { mode: 0o600 })
  fs.writeFileSync(path.join(dir, 'secret.key'), 'not a key', { mode: 0o600 })
  assert.equal(boot(dir).accounts[0].imapPass, 'legacy-plain')
  assert.ok(fs.existsSync(path.join(dir, 'account.json')))
})
