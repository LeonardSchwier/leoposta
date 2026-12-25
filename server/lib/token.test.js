import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadToken, allowedOrigins, signInLink } from './token.js'

const dirs = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-token-'))
  return { root, serverDir: path.join(root, 'server'), dataDir: path.join(root, 'data') }
}

test('the token is made once, kept in the data directory with mode 0600 and read again', () => {
  const { root, serverDir, dataDir } = dirs()
  try {
    const token = loadToken({ env: {}, serverDir, dataDir })
    assert.match(token, /^[0-9a-f]{64}$/)
    assert.equal(fs.statSync(path.join(dataDir, 'api-token')).mode & 0o777, 0o600)
    assert.equal(loadToken({ env: {}, serverDir, dataDir }), token)
  } finally { fs.rmSync(root, { recursive: true }) }
})

test('the environment comes first, then the token file of an existing checkout', () => {
  const { root, serverDir, dataDir } = dirs()
  try {
    fs.mkdirSync(serverDir)
    fs.writeFileSync(path.join(serverDir, '.dev-token'), 'kept\n')
    assert.equal(loadToken({ env: {}, serverDir, dataDir }), 'kept')
    assert.equal(loadToken({ env: { LEOPOSTA_TOKEN: 'given' }, serverDir, dataDir }), 'given')
    assert.equal(fs.existsSync(dataDir), false)
  } finally { fs.rmSync(root, { recursive: true }) }
})

test('the sign-in link carries the token in the fragment, which a browser never sends to a server', () => {
  assert.equal(signInLink('a b', allowedOrigins({ PORT: '3009' })[0]), 'http://localhost:3009/#token=a%20b')
  assert.deepEqual(allowedOrigins({ ALLOWED_ORIGINS: 'https://mail.example.test, http://localhost:1' }), ['https://mail.example.test', 'http://localhost:1'])
})
