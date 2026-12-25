import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSecrets, isSealed } from './secrets.js'

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-secrets-'))
const off = { LEOPOSTA_KEYRING: 'off' }

function fakeKeyring() {
  const entries = new Map()
  let available = true
  return {
    entries,
    lose: () => { available = false },
    run(_cmd, args, opts) {
      if (!available) return { status: 1, stdout: '', stderr: 'Cannot autolaunch D-Bus' }
      const id = args.at(-1)
      if (args[0] === 'store') { entries.set(id, opts.input); return { status: 0, stdout: '', stderr: '' } }
      return entries.has(id) ? { status: 0, stdout: entries.get(id), stderr: '' } : { status: 1, stdout: '', stderr: '' }
    }
  }
}
const bus = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nowhere' }

test('a sealed password opens again and does not contain the password', () => {
  const secrets = createSecrets({ env: off, dataDir: dir() })
  const sealed = secrets.seal('hunter2 ✓', 'acct-1:imapPass')
  assert.ok(isSealed(sealed))
  assert.ok(!sealed.includes('hunter2'))
  assert.equal(secrets.open(sealed, 'acct-1:imapPass'), 'hunter2 ✓')
})

test('the key file is created only when something is sealed, readable by the owner only', () => {
  const dataDir = dir()
  const secrets = createSecrets({ env: off, dataDir })
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false)
  secrets.seal('a', 'c')
  assert.equal(fs.statSync(path.join(dataDir, 'secret.key')).mode & 0o777, 0o600)
})

test('a value moved to another account or field does not open', () => {
  const secrets = createSecrets({ env: off, dataDir: dir() })
  assert.equal(secrets.open(secrets.seal('a', 'acct-1:imapPass'), 'acct-2:imapPass'), undefined)
})

test('a tampered or cut value does not open', () => {
  const secrets = createSecrets({ env: off, dataDir: dir() })
  const sealed = secrets.seal('password', 'c')
  const flipped = sealed.slice(0, -4) + (sealed.at(-4) === 'A' ? 'B' : 'A') + sealed.slice(-3)
  assert.equal(secrets.open(flipped, 'c'), undefined)
  assert.equal(secrets.open(sealed.slice(0, sealed.lastIndexOf(':') + 5), 'c'), undefined)
})

test('without its key a value does not open and no new key is created', () => {
  const dataDir = dir()
  const sealed = createSecrets({ env: off, dataDir }).seal('a', 'c')
  fs.rmSync(path.join(dataDir, 'secret.key'))
  assert.equal(createSecrets({ env: off, dataDir }).open(sealed, 'c'), undefined)
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false)
})

test('the environment key comes first and writes no key file', () => {
  const dataDir = dir()
  const env = { ...off, LEOPOSTA_SECRET_KEY: 'k'.repeat(32) }
  const sealed = createSecrets({ env, dataDir }).seal('a', 'c')
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false)
  assert.equal(createSecrets({ env, dataDir }).open(sealed, 'c'), 'a')
  assert.equal(createSecrets({ env: off, dataDir }).open(sealed, 'c'), undefined)
})

test('a short environment key is refused instead of being used', () => {
  assert.throws(() => createSecrets({ env: { ...off, LEOPOSTA_SECRET_KEY: 'short' }, dataDir: dir() }), /32 characters/)
})

test('with a keyring the key is stored there and not in the data directory', () => {
  const dataDir = dir()
  const keyring = fakeKeyring()
  const sealed = createSecrets({ env: bus, dataDir, run: keyring.run, platform: 'linux' }).seal('a', 'c')
  assert.equal(keyring.entries.size, 1)
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false)
  assert.equal(createSecrets({ env: bus, dataDir, run: keyring.run, platform: 'linux' }).open(sealed, 'c'), 'a')
})

test('a keyring that stops answering locks its values; new ones go to the key file', () => {
  const dataDir = dir()
  const keyring = fakeKeyring()
  const sealed = createSecrets({ env: bus, dataDir, run: keyring.run, platform: 'linux' }).seal('a', 'c')
  keyring.lose()
  const later = createSecrets({ env: bus, dataDir, run: keyring.run, platform: 'linux' })
  assert.equal(later.open(sealed, 'c'), undefined)
  const fresh = later.seal('b', 'c')
  assert.equal(later.open(fresh, 'c'), 'b')
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), true)
})
