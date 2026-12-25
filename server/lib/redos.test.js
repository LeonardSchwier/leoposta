import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { armorLine, PRIVATE_KEY_BLOCK } from './armor.js'
import { trimEndChar, trimStartChar } from './trim.js'
import { parseAddr } from './address.js'
import { sameHref } from './dav.js'
import { cleanSnippet } from './snippet.js'
import { splitIcsByUid } from './ics.js'

import { linearTime, describeTiming } from '../testing/linearTime.js'

function linear(label, build, opts) {
  const r = linearTime(build, opts)
  assert.ok(r.ok, `${label} is not linear: ${describeTiming(r)}`)
}

test('trimEndChar / trimStartChar', () => {
  assert.equal(trimEndChar('/a/b///', '/'), '/a/b')
  assert.equal(trimEndChar('///', '/'), '')
  assert.equal(trimEndChar('', '/'), '')
  assert.equal(trimStartChar('//a/', '/'), 'a/')
  assert.equal(trimEndChar('ab��', '�'), 'ab')
  linear('trimEndChar', (n) => { const s = '/'.repeat(n) + 'x'; return () => trimEndChar(s, '/') })
})

test('parseAddr: "Name addr" without brackets, same results, linear', () => {
  assert.deepEqual(parseAddr('Erika Muster erika@x.test'), { name: 'Erika Muster', address: 'erika@x.test' })
  assert.deepEqual(parseAddr('Erika   erika@x.test  '), { name: 'Erika', address: 'erika@x.test' })
  assert.deepEqual(parseAddr('"Erika" <erika@x.test>'), { name: 'Erika', address: 'erika@x.test' })
  assert.deepEqual(parseAddr('erika@x.test'), { name: '', address: 'erika@x.test' })
  assert.deepEqual(parseAddr('just a name'), { name: 'just a name', address: '' })
  assert.deepEqual(parseAddr('bad @ thing'), { name: '', address: 'bad @ thing' })
  linear('parseAddr spaces', (n) => { const s = ' '.repeat(n) + 'x'; return () => parseAddr(s) })
  linear('parseAddr words', (n) => { const s = 'a '.repeat(n / 2) + 'b@c.test'; return () => parseAddr(s) })
})

test('sameHref: trailing slashes ignored, linear', () => {
  assert.equal(sameHref('/dav/a/', '/dav/a'), true)
  assert.equal(sameHref('/dav/a%20b///', '/dav/a b'), true)
  assert.equal(sameHref('/dav/a', '/dav/b'), false)
  linear('sameHref', (n) => { const s = '/'.repeat(n) + 'x'; return () => sameHref(s, '/x') })
})

test('cleanSnippet: trailing U+FFFD dropped, linear', () => {
  assert.equal(cleanSnippet('Hello  world��'), 'Hello world')
  assert.equal(cleanSnippet('> quoted\nreal text'), 'real text')
  linear('cleanSnippet', (n) => { const s = '\ufffd'.repeat(n) + 'x'; return () => cleanSnippet(s) })
})

test('splitIcsByUid: TZID/UID found as before, linear on many lines without ":"', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:abc-1', 'DTSTART;TZID=Europe/Berlin:20261115T100000', 'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')
  const groups = splitIcsByUid(ics)
  const all = JSON.stringify(groups)
  assert.ok(all.includes('abc-1'), all)
  assert.ok(all.includes('Europe/Berlin'), all)
  linear('splitIcsByUid', (n) => {
    const evil = 'BEGIN:VCALENDAR\r\nBEGIN:VTIMEZONE\r\n' + 'TZID\r\n'.repeat(n / 6) + 'END:VTIMEZONE\r\n' +
      'BEGIN:VEVENT\r\n' + 'UID\r\n'.repeat(n / 5) + 'END:VEVENT\r\nEND:VCALENDAR'
    return () => splitIcsByUid(evil)
  })
})

import { parseVcf } from './vcf.js'
test('parseVcf: UID found as before, linear on a card full of blank lines', () => {
  const one = parseVcf('BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Erika\r\nUID:urn:uuid:abc-1\r\nEND:VCARD\r\n')
  assert.ok(JSON.stringify(one).includes('abc-1'), JSON.stringify(one))
  const card = (n) => 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:X' + '\r\n'.repeat(n) + '\u0000\r\nEND:VCARD\r\n'
  assert.ok(card(30_000).length < 64 * 1024, 'the card must be under MAX_CARD_BYTES so the regex runs')
  linear('parseVcf', (n) => { const evil = card(n); return () => parseVcf(evil) }, { n: 7_500 })
})

process.env.LEOPOSTA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-redos-'))
const { findPgpPayload, processPgp, savePgp } = await import('./pgp.js')

test('PGP armor: many BEGIN lines without an END are scanned in linear time', () => {
  const begin = (label, n) => { const line = `${armorLine('BEGIN', label)}\n`; return line.repeat(n / line.length) }
  const wide = { n: 150_000 }
  for (const label of ['MESSAGE', 'SIGNED MESSAGE', 'ENCRYPTED MESSAGE']) {
    linear(`findPgpPayload text, ${label}`, (n) => { const text = begin(label, n); return () => findPgpPayload({ text, attachments: [] }) }, wide)
    linear(`processPgp, ${label}`, (n) => { const text = begin(label, n); return () => { processPgp(text, null).catch(() => {}) } }, wide)
  }
  linear('findPgpPayload attachment', (n) => {
    const content = Buffer.from(begin('MESSAGE', n))
    const attachments = [
      { contentType: 'application/pgp-encrypted', content: Buffer.from('Version: 1') },
      { contentType: 'application/octet-stream', filename: 'encrypted.asc', content }
    ]
    return () => findPgpPayload({ text: '', attachments })
  }, wide)
  linear('savePgp private key', (n) => {
    const privateAsc = begin(PRIVATE_KEY_BLOCK, n)
    return () => { savePgp({ id: 'acct-1', email: 'erika@example.test' }, { privateAsc }).catch(() => {}) }
  }, wide)
})
