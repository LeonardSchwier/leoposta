import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { check } from './android-parity.js'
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

for (const entry of [mapped, { ...mapped, android: null, androidDevice: device }]) {
  const runner = entry.android ? 'JVM' : 'device'
  test('a paired Linux and ' + runner + ' feature needs a fresh coverageReview when it becomes partial', () => {
    const partial = { ...entry, partial: 'Inbox only' }
    const reviewed = { ...partial, coverageReview: 'PR #84' }
    assert.deepEqual(compareCatalogues(catalogue(entry), catalogue(reviewed)), [])
    assert.deepEqual(compareCatalogues(catalogue(partial), catalogue(partial)), [])
    assert.deepEqual(compareCatalogues(catalogue({ ...gap, id: entry.id }), catalogue(partial)), [])
    for (const change of [partial, { ...partial, equivalent: 'Manual transfer', review: 'PR #42' }]) {
      assert.match(compareCatalogues(catalogue(entry), catalogue(change)).join(), /mail\.move:.*coverageReview/)
    }
  })

  test('a coverageReview cannot waive the release gap or lost ' + runner + ' evidence', () => {
    const reviewed = { ...entry, partial: 'Inbox only', coverageReview: 'PR #84' }
    const sha = 'a'.repeat(40)
    const report = id => ({ sha, cases: [{ id, status: 'passed' }] })
    const linux = report(entry.linux)
    const android = { ...report(mapped.android), device: true, deviceEvidence: report(device) }
    assert.deepEqual(check([reviewed], linux, android, sha), [entry.id + ': partial scenario coverage'])
    assert.match(compareCatalogues(catalogue(gap), catalogue(gap, reviewed)).join(), /mail\.move: new feature has partial coverage/)
    for (const missing of ['linux', entry.android ? 'android' : 'androidDevice']) {
      const current = { ...reviewed, [missing]: null }
      if (missing === 'androidDevice') delete current.androidDevice
      assert.match(compareCatalogues(catalogue(entry), catalogue(current)).join(), new RegExp('lost ' + missing + ' test'))
    }
  })
}

test('adding whitespace to a previous coverage reference does not renew it', () => {
  const previous = { ...mapped, coverageReview: ' PR #84 ' }
  const partial = { ...previous, partial: 'Inbox only' }
  for (const coverageReview of [previous.coverageReview, 'PR #84', '  PR #84\t']) {
    assert.match(compareCatalogues(catalogue(previous), catalogue({ ...partial, coverageReview })).join(), /mail\.move:.*coverageReview/)
  }
  assert.deepEqual(compareCatalogues(catalogue(previous), catalogue({ ...partial, coverageReview: 'PR #85' })), [])
})

test('a revised equivalent needs its own review even after trimming', () => {
  const previous = { ...mapped, equivalent: 'Manual transfer', review: ' PR #42 ' }
  const changed = { ...previous, equivalent: 'Import by file', coverageReview: 'PR #84' }
  assert.deepEqual(compareCatalogues(catalogue(previous), catalogue(previous)), [])
  assert.deepEqual(compareCatalogues(catalogue(previous), catalogue({ ...changed, review: 'PR #43' })), [])
  for (const review of [previous.review, 'PR #42', '  PR #42\t']) {
    assert.match(compareCatalogues(catalogue(previous), catalogue({ ...changed, review })).join(), /mail\.move:.*review/)
  }
})

test('surrounding spaces do not change a pending platform equivalent', () => {
  const pending = { ...gap, equivalent: 'Manual transfer', review: null }
  assert.deepEqual(compareCatalogues(catalogue(pending), catalogue({ ...pending, equivalent: ' Manual transfer ' })), [])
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
      { equivalent: [] }, { review: ' ' }, { partial: 1 },
      { coverageReview: null }, { coverageReview: '  ' }, { coverageReview: 1 }, { coverageReview: [] }].map(change => catalogue({ ...gap, ...change }))
  ]) {
    assert.throws(() => compareCatalogues(invalid, good), /catalogue/i)
    assert.throws(() => compareCatalogues(good, invalid), /catalogue/i)
  }
})

function temporaryCatalogue(t) {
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
  const command = fileURLToPath(new URL('./android-parity-continuity.js', import.meta.url))
  const run = sha => spawnSync(process.execPath, [command, sha], { cwd: root, encoding: 'utf8' })
  return { root, file, write, commit, run }
}

test('the exact Git base is compared with the working copy and unreadable inputs fail', t => {
  const { root, file, write, commit, run } = temporaryCatalogue(t)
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
  assert.equal(run(latest).status, 0)
  const failed = run(base)
  assert.equal(failed.status, 1)
  assert.equal(failed.stdout, '')
  assert.match(failed.stderr, /mail.move: removed stable ID/)
  const partial = { ...mapped, partial: 'Inbox only' }
  write(JSON.stringify(catalogue(partial)))
  const reduced = run(base)
  assert.equal(reduced.status, 1)
  assert.match(reduced.stderr, /mail\.move:.*coverageReview/)
  write(JSON.stringify(catalogue({ ...partial, coverageReview: 'PR #84' })))
  assert.equal(run(base).status, 0)
  for (const sha of [undefined, '', 'HEAD', '--help', base.slice(0, 7), '0'.repeat(40), 'f'.repeat(40), missing, broken]) {
    assert.throws(() => compareWithBase(sha, root), /base/i)
  }
  write('{')
  assert.throws(() => compareWithBase(base, root), /current/i)
  rmSync(join(root, file))
  assert.throws(() => compareWithBase(base, root), /current/i)
})

test('the CLI compares mapping counts once per ID without printing catalogue content', t => {
  const { write, commit, run } = temporaryCatalogue(t)
  const pending = { equivalent: 'Open on demand', review: null }
  const link = { ...mapped, ...pending, id: 'mail.link' }
  const inbox = { ...gap, ...pending }
  const search = { ...gap, linux: mapped.linux, id: 'mail.search' }
  const color = { ...mapped, ...pending, id: 'mail.color', partial: 'Headers only' }
  const compose = { ...search, id: 'mail.compose', androidDevice: device, additionalDeviceTests: ['open twice'] }
  write(JSON.stringify(catalogue(inbox, mapped, search, color, link, compose)))
  const base = commit()
  write(JSON.stringify(catalogue(
    { ...inbox, linux: mapped.linux, androidDevice: device, partial: 'Inbox only' },
    mapped, { ...search, android: mapped.android },
    { ...link, id: color.id, review: 'Reviewed separately' }, link, compose,
    { ...mapped, id: 'mail.archive' }
  )))
  const result = run(base)
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, [
    '### Linux and Android test mappings',
    '',
    '| Catalogue | Base | Current |',
    '| --- | ---: | ---: |',
    '| Feature IDs | 6 | 7 |',
    '| Paired | 4 | 7 |',
    '| Missing at least one mapping | 2 | 0 |',
    '| Paired with partial coverage | 1 | 1 |',
    '| Only equivalence review outstanding | 1 | 1 |',
    '| IDs with an open catalogue issue | 4 | 2 |',
    '| IDs without an open catalogue issue | 2 | 5 |',
    '',
    'Each feature counts once in the open total. Test execution is reported separately.',
    ''
  ].join('\n'))
})
