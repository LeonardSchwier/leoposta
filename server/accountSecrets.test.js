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
