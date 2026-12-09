import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installedVersions } from './installed.js'

function layout(revs, current) {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-lib-'))
  for (const rev of revs) fs.mkdirSync(path.join(lib, rev, 'lib', 'Leoposta', 'backend', 'server'), { recursive: true })
  if (current) fs.symlinkSync(current, path.join(lib, 'current'))
  return lib
}
const serverDir = (lib, rev) => path.join(lib, rev, 'lib', 'Leoposta', 'backend', 'server')

test('an installed backend knows its own version and the one the update installed since', () => {
  const lib = layout(['0596f49837a8', 'b64fa4e6bf32'], 'b64fa4e6bf32')
  assert.deepEqual(installedVersions(serverDir(lib, '0596f49837a8')), { running: '0596f49837a8', installed: 'b64fa4e6bf32' })
  assert.deepEqual(installedVersions(serverDir(lib, 'b64fa4e6bf32')), { running: 'b64fa4e6bf32', installed: 'b64fa4e6bf32' })
  fs.rmSync(lib, { recursive: true, force: true })
})

test('outside an installed layout, or with a broken link, there is nothing to compare', () => {
  assert.deepEqual(installedVersions('/srv/checkout/leoposta/server'), { running: '', installed: '' })
  const noLink = layout(['0596f49837a8'], null)
  assert.deepEqual(installedVersions(serverDir(noLink, '0596f49837a8')), { running: '0596f49837a8', installed: '' })
  const odd = layout(['0596f49837a8'], '../../etc')
  assert.deepEqual(installedVersions(serverDir(odd, '0596f49837a8')), { running: '0596f49837a8', installed: '' })
  const notRev = layout(['not a rev'], 'not a rev')
  assert.deepEqual(installedVersions(serverDir(notRev, 'not a rev')), { running: '', installed: '' })
  const dirty = layout(['0596f49837a8-dirty', 'b64fa4e6bf32'], 'b64fa4e6bf32')
  assert.deepEqual(installedVersions(serverDir(dirty, '0596f49837a8-dirty')), { running: '0596f49837a8-dirty', installed: 'b64fa4e6bf32' })
  for (const d of [noLink, odd, notRev, dirty]) fs.rmSync(d, { recursive: true, force: true })
})
