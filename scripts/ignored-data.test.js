import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

// An old checkout uses server/ itself as the data directory (server/lib/dataDir.js).
const PRIVATE = [
  '.dev-token', 'api-token', 'accounts.json', 'account.json', 'scheduled.json', 'rules.json', 'rule-cursors.json',
  'ui-state.json', 'pgp_private.asc', 'pgp_publics.asc', 'pgp_passphrase.txt', 'pgp-keys/key.asc', 'offline/mail.db',
  'accounts.json.corrupt-1', 'accounts.json.tmp',
].map(name => `server/${name}`)

const dockerPatterns = fs.readFileSync(path.join(root, '.dockerignore'), 'utf-8').split('\n').map(l => l.trim()).filter(Boolean)
const dockerIgnores = (file) => dockerPatterns.some(p => path.matchesGlob(file, p) || path.matchesGlob(file, `${p}/**`))

test('git ignores every private file the server can store in the checkout', () => {
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: root, input: PRIVATE.join('\n'), encoding: 'utf-8' })
  assert.deepEqual(ignored.trim().split('\n'), PRIVATE)
})

test('a container image built from the checkout leaves them out, but keeps the server code', () => {
  assert.deepEqual(PRIVATE.filter(f => !dockerIgnores(f)), [])
  assert.deepEqual(['server/index.js', 'server/lib/offline/index.js', 'server/lib/token.js'].filter(dockerIgnores), [])
})
