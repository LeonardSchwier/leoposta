import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildInfo, applyBuildInfo } from './build-info.js'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('buildInfo: the package version and the short commit of the checkout', () => {
  const info = buildInfo()
  assert.equal(info.version, pkg.version)
  assert.match(info.build, /^[0-9a-f]{7,12}$/)
})

test('buildInfo outside a git checkout has no build id instead of failing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-nogit-'))
  try {
    assert.deepEqual(buildInfo(dir), { version: pkg.version, build: '' })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('applyBuildInfo puts both into the VITE_ variables the app reads', () => {
  const env = {}
  applyBuildInfo(env, { version: '1.2.3', build: 'abc1234' })
  assert.deepEqual(env, { VITE_LEOPOSTA_VERSION: '1.2.3', VITE_LEOPOSTA_BUILD: 'abc1234' })
})
