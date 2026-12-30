import test from 'node:test'
import assert from 'node:assert/strict'
import { check, exitStatus } from './android-parity.js'

const sha = 'a'.repeat(40)
const feature = { id: 'mail.send', linux: 'send now', android: 'Compose.send' }
const linux = { sha, cases: [{ id: 'send now', status: 'passed' }] }
const android = { sha, device: true, cases: [{ id: 'Compose.send', status: 'passed' }] }

test('both platforms must pass the named case on this revision', () => {
  assert.deepEqual(check([feature], linux, android, sha), [])
})

test('duplicate features and missing platform mappings are failures', () => {
  assert.deepEqual(check([feature, feature], linux, android, sha), ['mail.send: duplicate id'])
  assert.deepEqual(check([{ ...feature, android: null }], linux, android, sha),
    ['mail.send: android unmapped'])
})

test('skip, failure and ambiguous duplicate results cannot count as a pass', () => {
  for (const status of ['skipped', 'failed']) {
    const result = { id: 'Compose.send', status }
    for (const cases of [[result], [...android.cases, result]]) {
      assert.deepEqual(check([feature], linux, { sha, device: true, cases }, sha),
        ['mail.send: android missing or not passed'])
    }
  }
})

test('stale and empty evidence cannot unlock distribution', () => {
  assert.ok(check([feature], { ...linux, sha: 'b'.repeat(40) }, android, sha).includes('linux: wrong revision'))
  assert.ok(check([feature], linux, { sha, cases: [] }, sha).includes('android: empty report'))
  assert.ok(check([], linux, android, sha).length > 0)
  assert.ok(check([feature], null, null, sha).length > 0)
})

test('stale case links and unmapped behaviours are listed in stable order', () => {
  assert.deepEqual(check([feature, { id: 'app.update', linux: null, android: null }],
    linux, { sha, device: true, cases: [{ id: 'other', status: 'passed' }] }, sha), [
    'app.update: android unmapped', 'app.update: linux unmapped',
    'mail.send: android missing or not passed'
  ])
})

test('platform equivalents need a review reference', () => {
  const alternate = { ...feature, equivalent: 'Native share sheet', review: null }
  assert.deepEqual(check([alternate], linux, android, sha), ['mail.send: unreviewed equivalent'])
  assert.deepEqual(check([{ ...alternate, review: 'review-42' }], linux, android, sha), [])
})

test('catalogue has stable unique IDs and explicit platform fields', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json', 'utf8'))
  assert.ok(features.length > 0)
  assert.equal(new Set(features.map(entry => entry.id)).size, features.length)
  for (const feature of features) {
    assert.match(feature.id, /^[a-z]+\.[a-z0-9-]+$/)
    for (const platform of ['linux', 'android']) {
      assert.ok(feature[platform] === null || typeof feature[platform] === 'string')
    }
  }
})

test('each additional journey needs real device evidence at the same revision', () => {
  const primary = { id: 'open', status: 'passed' }
  const extra = { id: 'reopen', status: 'passed' }
  const row = { ...feature, androidDevice: primary.id, additionalDeviceTests: [extra.id] }
  const verify = cases => check([row], linux, { ...android, deviceEvidence: { sha, cases } }, sha)
  assert.deepEqual(verify([primary, extra]), [])
  for (const cases of [[primary], [extra], [primary, { ...extra, status: 'failed' }], [primary, extra, extra]]) {
    assert.deepEqual(verify(cases), ['mail.send: android device missing or not passed'])
  }
  assert.deepEqual(check([{ ...row, additionalDeviceTests: [primary.id] }], linux,
    { ...android, deviceEvidence: { sha, cases: [primary] } }, sha), ['mail.send: android device missing or not passed'])
})

test('porting CI can report gaps while the default command rejects missing reports', () => {
  const gaps = check([feature], null, null, sha)
  assert.equal(exitStatus(gaps), 1)
  assert.equal(exitStatus(gaps, 'true'), 0)
  assert.equal(exitStatus([], 'false'), 0)
})

test('omitting device evidence must not allow release', () => {
  for (const device of [null, undefined, 'true', false]) {
    assert.ok(check([feature], linux, { ...android, device }, sha).some(reason => reason.includes('device execution missing')))
  }
})

test('device-specific mappings require independent evidence even when a host case has the same name', () => {
  const item = { ...feature, android: null, androidDevice: feature.android }
  const deviceEvidence = { sha, cases: android.cases }
  assert.deepEqual(check([item], linux, android, sha), ['mail.send: android device missing or not passed'])
  assert.deepEqual(check([item], linux, { ...android, deviceEvidence }, sha), [])
  assert.deepEqual(check([item], linux, { ...android, device: false, deviceEvidence }, sha),
    ['android: incomplete device coverage (selected journeys only)'])
  for (const bad of [{ ...deviceEvidence, sha: 'b'.repeat(40) }, { sha, cases: [] },
    { sha, cases: [{ id: feature.android, status: 'skipped' }] }]) {
    assert.ok(check([item], linux, { ...android, deviceEvidence: bad }, sha).includes('mail.send: android device missing or not passed'))
  }
  assert.deepEqual(check([{ ...item, android: 'another' }], linux, { ...android, deviceEvidence }, sha),
    ['mail.send: android missing or not passed'])
  assert.deepEqual(check([{ ...item, partial: 'transport only' }], linux, { ...android, deviceEvidence }, sha),
    ['mail.send: partial scenario coverage'])
})
