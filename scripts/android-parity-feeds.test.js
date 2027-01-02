import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { check, deviceJourneys } from './android-parity.js'

const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
const selected = ['subscribe-ics', 'subscribe-webcal', 'read-only', 'subscription-limit', 'refresh']
  .map(name => features.find(row => row.id === 'calendar.' + name))
const sha = 'a'.repeat(40)
const passed = ids => ({ sha, cases: [...new Set(ids)].map(id => ({ id, status: 'passed' })) })

test('calendar subscriptions require the renewal and capacity journeys even when host checks pass', () => {
  const linux = passed(selected.map(row => row.linux))
  const android = passed(selected.map(row => row.android).filter(Boolean))
  const devices = selected.flatMap(deviceJourneys)
  for (const row of selected) assert.ok(deviceJourneys(row).length, row.id)
  assert.equal(new Set(devices).size, 2)
  for (const id of devices) assert.match(id, /^android-feeds\.device\.ts#/)
  const issues = evidence => check(selected, linux, { ...android, deviceEvidence: passed(evidence) }, sha)
    .filter(issue => issue.startsWith('calendar.'))
  assert.deepEqual(issues(devices), [])
  for (const omitted of new Set(devices)) {
    const incomplete = issues(devices.filter(id => id !== omitted))
    for (const row of selected) {
      assert.equal(incomplete.some(issue => issue.startsWith(row.id + ':')), deviceJourneys(row).includes(omitted), row.id)
    }
  }
})

test('whole series edits and removals require the shared server journey and its matching device proof', () => {
  const cases = ['edit', 'delete'].map(name => features.find(row => row.id === 'calendar.' + name + '-series'))
  const targets = cases.flatMap(deviceJourneys)
  assert.equal(targets.length, 2)
  assert.equal(new Set(targets).size, 1)
  assert.match(targets[0], /^android-series\.device\.ts#/)
  assert.equal(new Set(cases.map(row => row.android)).size, 2)
  const linux = passed(cases.map(row => row.linux))
  const android = passed(cases.map(row => row.android))
  const compare = (web, host, devices) =>
    check(cases, web, { ...host, device: true, deviceEvidence: passed(devices) }, sha)
  for (const row of cases) {
    assert.match(row.linux, /^calendar-series\.spec\.ts#/)
    assert.match(row.android, /\.CalendarSeriesTest\./)
    assert.ok(compare(linux, android, []).includes(row.id + ': android device missing or not passed'))
  }
  const limits = cases.filter(row => row.partial).map(row => row.id + ': partial scenario coverage').sort()
  assert.deepEqual(compare(linux, android, targets), limits)
  for (const platform of ['linux', 'android']) {
    const expected = [...limits, platform + ': empty report',
      ...cases.map(row => row.id + ': ' + platform + ' missing or not passed')]
    const result = platform === 'linux' ? compare(passed([]), android, targets) : compare(linux, passed([]), targets)
    assert.deepEqual(result, expected.sort())
  }
})
