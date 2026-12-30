import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { compareCatalogues, compareWithBase } from './android-parity-continuity.js'

const gap = { id: 'mail.read', linux: null, android: null }
const mapped = { id: 'mail.move', linux: 'move.spec.ts#move', android: 'Delivery.main' }
const device = 'move.device.ts#move'
const catalogue = (...features) => ({ features })

test('old gaps may remain or gain partial cases and mappings may be replaced', () => {
  const base = catalogue(gap, mapped)
  assert.deepEqual(compareCatalogues(base, base), [])
  assert.deepEqual(compareCatalogues(base, catalogue(
    { ...mapped, linux: 'mail.spec.ts#move', android: 'MailTest.move' },
    { ...gap, androidDevice: device, partial: 'Inbox only' }
  )), [])
})

test('stable IDs and each previously mapped runner are retained', () => {
  const feature = { ...mapped, androidDevice: device }
  const base = catalogue(feature)
  assert.match(compareCatalogues(base, catalogue(gap)).join(), /mail.move/)
  for (const field of ['linux', 'android', 'androidDevice']) {
    const current = { ...feature, [field]: null }
    if (field === 'androidDevice') delete current.androidDevice
    assert.match(compareCatalogues(base, catalogue(current)).join(), new RegExp(field))
  }
})

test('additional device journeys cannot be dropped or replaced with duplicate names', () => {
  const second = 'move.device.ts#move again'
  const both = { ...mapped, androidDevice: device, additionalDeviceTests: [second] }
  const base = catalogue(both)
  assert.deepEqual(compareCatalogues(base, base), [])
  assert.deepEqual(compareCatalogues(base, catalogue({ ...both, additionalDeviceTests: ['other test'] })), [])
  assert.match(compareCatalogues(base, catalogue({ ...mapped, androidDevice: device })).join(), /lost androidDevice/)
  for (const value of [null, [], [''], [device], [second, second], 'lost']) {
    assert.throws(() => compareCatalogues(base, catalogue({ ...both, additionalDeviceTests: value })), /device/i)
  }
  assert.throws(() => compareCatalogues(base, catalogue({ ...mapped, additionalDeviceTests: [second] })), /device/i)
})

test('new features require complete Linux and Android evidence', () => {
  const base = catalogue(gap)
  for (const feature of [mapped, { ...mapped, android: null, androidDevice: device }]) {
    assert.deepEqual(compareCatalogues(base, catalogue(gap, feature)), [])
  }
  for (const change of [{ linux: null }, { android: null }, { partial: 'Inbox only' }]) {
    assert.match(compareCatalogues(base, catalogue(gap, { ...mapped, ...change })).join(), /mail.move/)
  }
})

test('platform substitutes need review while old outstanding reviews remain visible', () => {
  const pending = { ...gap, equivalent: 'Manual transfer', review: null }
  const reviewed = { ...pending, review: 'PR #42' }
  assert.deepEqual(compareCatalogues(catalogue(pending), catalogue(pending)), [])
  assert.deepEqual(compareCatalogues(catalogue(gap), catalogue(reviewed)), [])
  for (const previous of [gap, reviewed, pending]) {
    const changed = { ...pending, equivalent: 'Import by file' }
    assert.match(compareCatalogues(catalogue(previous), catalogue(changed)).join(), /review/)
  }
  assert.match(compareCatalogues(catalogue(reviewed), catalogue(pending)).join(), /review/)
  assert.match(compareCatalogues(catalogue(gap), catalogue(gap, { ...mapped, equivalent: pending.equivalent })).join(), /review/)
})

test('both inputs reject malformed entries and duplicate IDs', () => {
  const good = catalogue(gap)
  for (const invalid of [null, {}, { features: {} }, catalogue(null), catalogue(gap, gap),
    catalogue({ id: gap.id, linux: null }), catalogue({ id: gap.id, android: null }),
    ...[{ id: ' ' }, { id: 'mail.read.extra' }, { id: '1.read' }, { linux: '  ' }, { android: false }, { androidDevice: '' },
      { equivalent: [] }, { review: ' ' }, { partial: 1 }].map(change => catalogue({ ...gap, ...change }))
  ]) {
    assert.throws(() => compareCatalogues(invalid, good), /catalogue/i)
    assert.throws(() => compareCatalogues(good, invalid), /catalogue/i)
  }
})

test('the exact Git base is compared with the working copy and unreadable inputs fail', t => {
  const root = mkdtempSync(join(tmpdir(), 'parity-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = 'docs/android-parity.json'
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  mkdirSync(join(root, 'docs'))
  const write = data => writeFileSync(join(root, file), data)
  function commit() {
    git('add', 'docs')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Fixture')
    return git('rev-parse', 'HEAD')
  }
  writeFileSync(join(root, 'docs/inventory'), '')
  const missing = commit()
  write('{')
  const broken = commit()
  write(JSON.stringify(catalogue(mapped)))
  const base = commit()
  write(JSON.stringify(catalogue(gap)))
  const latest = commit()
  assert.deepEqual(compareWithBase(latest, root), [])
  assert.match(compareWithBase(base, root).join(), /mail.move/)
  const command = fileURLToPath(new URL('./android-parity-continuity.js', import.meta.url))
  const run = sha => spawnSync(process.execPath, [command, sha], { cwd: root, encoding: 'utf8' })
  assert.equal(run(latest).status, 0)
  const failed = run(base)
  assert.equal(failed.status, 1)
  assert.match(failed.stderr, /mail.move: removed stable ID/)
  for (const sha of [undefined, '', 'HEAD', '--help', base.slice(0, 7), '0'.repeat(40), 'f'.repeat(40), missing, broken]) {
    assert.throws(() => compareWithBase(sha, root), /base/i)
  }
  write('{')
  assert.throws(() => compareWithBase(base, root), /current/i)
  rmSync(join(root, file))
  assert.throws(() => compareWithBase(base, root), /current/i)
})
