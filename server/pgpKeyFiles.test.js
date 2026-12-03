// The PGP key files are written like the other state files (lib/jsonFile.js
// writeFileAtomic: temp file, fsync, rename), and the temp file of a save that
// a killed process never finished, which holds the whole key, is removed at
// start, in the data directory and in pgp-keys/.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-pgpkeyfiles-'))
process.env.LEOPOSTA_TOKEN = 'pgp-keyfiles-token-0123456789abcdef'
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

// A pid that is not running: the leftovers of a killed save.
const DEAD = 2 ** 22 + 12345
fs.mkdirSync(path.join(DATA_DIR, 'pgp-keys'), { mode: 0o700 })
const staleKeyring = path.join(DATA_DIR, `pgp_publics.asc.${DEAD}.tmp`)
const stalePrivate = path.join(DATA_DIR, 'pgp-keys', `acct-a.asc.${DEAD}.tmp`)
const otherFile = path.join(DATA_DIR, 'pgp-keys', 'notes.txt.1.tmp')
for (const f of [staleKeyring, stalePrivate, otherFile]) fs.writeFileSync(f, '-----BEGIN PGP PRIVATE KEY BLOCK-----', { mode: 0o600 })

const pgp = await import('./lib/pgp.js')
const { makeKey } = await import('./fixtures/pgpMail.js')
const acct = { id: 'acct-a', email: 'erika@example.test' }
let key

before(async () => { key = await makeKey({ email: 'erika@example.test' }) })
after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }))

test('a key file temp left by a killed save is removed at start; other files are not touched', () => {
  assert.equal(fs.existsSync(staleKeyring), false, 'keyring temp removed')
  assert.equal(fs.existsSync(stalePrivate), false, 'private key temp removed')
  assert.equal(fs.existsSync(otherFile), true, 'not a key file: left alone')
})

test('saving keys leaves only the key files, mode 0600, and no temp file', async () => {
  await pgp.savePgp(acct, { privateAsc: key.privateKey, publicAsc: key.publicKey })
  const priv = pgp.keyFileFor(acct)
  const pub = path.join(DATA_DIR, 'pgp_publics.asc')
  for (const f of [priv, pub]) assert.equal(fs.statSync(f).mode & 0o777, 0o600, f)
  const temps = [...fs.readdirSync(DATA_DIR), ...fs.readdirSync(path.join(DATA_DIR, 'pgp-keys'))].filter((n) => /\.\d+\.tmp$/.test(n) && n !== path.basename(otherFile))
  assert.deepEqual(temps, [])
  assert.equal((await pgp.listPublicKeys()).length, 1)
})
