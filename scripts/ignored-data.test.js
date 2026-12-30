import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const STORED_IN_OLD_CHECKOUTS = [
  '.dev-token', 'api-token', 'secret.key', 'accounts.json', 'account.json', 'scheduled.json', 'snoozed.json', 'sends.json', 'rules.json', 'rule-cursors.json',
  'ui-state.json', 'pgp_private.asc', 'pgp_publics.asc', 'pgp_passphrase.txt', 'pgp-keys/key.asc', 'smime-keys/account.json', 'smime-recipients.json', 'smime-authorities.json', 'offline/mail.db',
  'smime-revocations.json', 'accounts.json.corrupt-1', 'accounts.json.tmp',
].map(name => `server/${name}`)

const dockerPatterns = fs.readFileSync(path.join(root, '.dockerignore'), 'utf-8').split('\n').map(l => l.trim()).filter(Boolean)
const dockerIgnores = (file) => dockerPatterns.some(p => path.matchesGlob(file, p) || path.matchesGlob(file, `${p}/**`))

test('git ignores every private file the server can store in the checkout', () => {
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: root, input: STORED_IN_OLD_CHECKOUTS.join('\n'), encoding: 'utf-8' })
  assert.deepEqual(ignored.trim().split('\n'), STORED_IN_OLD_CHECKOUTS)
})

test('a container image built from the checkout leaves them out, but keeps the server code', () => {
  assert.deepEqual(STORED_IN_OLD_CHECKOUTS.filter(f => !dockerIgnores(f)), [])
  assert.deepEqual(['server/index.js', 'server/lib/offline/index.js', 'server/lib/token.js'].filter(dockerIgnores), [])
})
