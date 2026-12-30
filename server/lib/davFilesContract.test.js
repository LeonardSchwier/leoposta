import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseVcf } from './vcf.js'
import { mergeCalendars, splitIcsByUid, unfoldLines } from './ics.js'

const contract = JSON.parse(readFileSync(new URL('../../docs/contracts/dav-files.json', import.meta.url), 'utf8'))

function parse(kind, text) {
  if (kind === 'Event') {
    return { records: splitIcsByUid(text).map(({ ics }) => ics), rejected: 0 }
  }
  assert.equal(kind, 'Contact')
  const { cards, errors } = parseVcf(text)
  return { records: cards.map(({ raw }) => raw), rejected: errors.length }
}

function verify(records, expected) {
  assert.equal(records.length, expected.length)
  const ids = new Set()
  for (const [index, raw] of records.entries()) {
    const lines = unfoldLines(raw)
    const uid = lines.find(line => line.startsWith('UID:'))
    assert.ok(uid && uid.slice(4).trim())
    ids.add(uid)
    for (const line of expected[index].contains) assert.ok(lines.includes(line), line)
    for (const line of expected[index].excludes ?? []) assert.ok(!lines.includes(line), line)
  }
  assert.equal(ids.size, expected.length)
  return ids
}

test('DAV document fixtures cover contacts and calendar events', () => {
  assert.equal(contract.version, 1)
  assert.deepEqual(new Set(contract.cases.map(item => item.kind)), new Set(['Contact', 'Event']))
})

for (const { id, kind, source, expected, rejected } of contract.cases) {
  test('DAV file exchange / ' + id, () => {
    const first = parse(kind, source)
    assert.equal(first.rejected, rejected)
    const ids = verify(first.records, expected)
    const exported = kind === 'Contact' ? first.records.join('') : mergeCalendars(first.records)
    const next = parse(kind, exported)
    assert.equal(next.rejected, 0)
    assert.deepEqual(verify(next.records, expected), ids)
  })
}
