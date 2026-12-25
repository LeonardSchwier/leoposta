import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSecrets, isSealed } from './secrets.js'

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-secrets-'))
const off = { LEOPOSTA_KEYRING: 'off' }

function fakeKeyring() {
  const entries = []
  const calls = []
  let available = true
  let hangs = false
  const pairs = (list) => Array.from({ length: list.length / 2 }, (_, i) => `${list[2 * i]}=${list[2 * i + 1]}`)
  return {
    entries,
    calls,
    lose: () => { available = false },
    hang: () => { hangs = true },
    run(_cmd, args, opts) {
      calls.push(args[0])
      if (hangs) return { status: null, signal: 'SIGTERM', stdout: '', stderr: '' }
      if (!available) return { status: 1, stdout: '', stderr: 'Cannot autolaunch D-Bus' }
      const wanted = pairs(args.slice(args[0] === 'store' ? 2 : 1))
      if (args[0] === 'store') {
        const same = entries.findIndex((e) => e.attributes.join() === wanted.join())
        const entry = { attributes: wanted, value: opts.input }
        if (same >= 0) entries[same] = entry
        else entries.push(entry)
        return { status: 0, stdout: '', stderr: '' }
      }
      const found = entries.find((e) => wanted.every((w) => e.attributes.includes(w)))
      return found ? { status: 0, stdout: found.value, stderr: '' } : { status: 1, stdout: '', stderr: '' }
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
  assert.equal(keyring.entries.length, 1)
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

test('a keyring that wrongly reports no key never gets its key overwritten', () => {
  const dataDir = dir()
  const keyring = fakeKeyring()
  const options = { env: bus, dataDir, run: keyring.run, platform: 'linux' }
  const first = createSecrets(options).seal('a', 'c')
  let blind = 2
  const forgetful = (cmd, args, opts) => args[0] === 'lookup' && blind-- > 0 ? { status: 1, stdout: '', stderr: '' } : keyring.run(cmd, args, opts)
  const second = createSecrets({ ...options, run: forgetful }).seal('b', 'c')
  const later = createSecrets(options)
  assert.equal(later.open(first, 'c'), 'a')
  assert.equal(later.open(second, 'c'), 'b')
})

test('a keyring that does not answer is asked once, then left alone', () => {
  const dataDir = dir()
  const keyring = fakeKeyring()
  const options = { env: bus, dataDir, run: keyring.run, platform: 'linux' }
  const sealed = createSecrets(options).seal('a', 'c')
  keyring.hang()
  keyring.calls.length = 0
  const later = createSecrets(options)
  for (let i = 0; i < 3; i++) assert.equal(later.open(sealed, 'c'), undefined)
  later.seal('b', 'c')
  assert.equal(keyring.calls.length, 1)
})

test('the key file appears complete or not at all, and leaves no temp file', () => {
  const dataDir = dir()
  createSecrets({ env: off, dataDir }).seal('a', 'c')
  assert.deepEqual(fs.readdirSync(dataDir), ['secret.key'])
  assert.match(fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8'), /^[0-9a-f]{64}$/)
})
