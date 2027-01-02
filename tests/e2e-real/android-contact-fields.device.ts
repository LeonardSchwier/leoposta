import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseCard, storablePhoto } from '../../server/lib/vcf.js'
import { cardExtras } from '../../src/lib/vcf'
import { requireDeviceStack, runDevice } from './android-device'
import { Dav } from './dav'
import { DAV_PORT } from './fixtures'

test('Android saves two addresses, numbers, a birthday and photo and refuses a stale contact edit', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('people-' + run)
  const book = await dav.mkaddressbook('contacts', 'Contacts')
  const example = JSON.parse(readFileSync('docs/contracts/contact-fields.json', 'utf8'))
  const template = example.cases.find((entry: { version: string }) => entry.version === '4.0')
  const original = template.base.replace('END:VCARD', template.added.join('\r\n') + '\r\nEND:VCARD')
  const existing = book + 'example.vcf'
  await dav.put(existing, storablePhoto(original), 'text/vcard')
  const before = await dav.list(book)
  expect(Object.keys(before)).toEqual([existing])
  expect(cardExtras(before[existing])).toEqual({ birthday: example.birthday, photo: example.photo })

  const output = await runDevice({
    name: 'ContactFieldsTest', provider: DAV_PORT, port: 'tcp:19999', certificate: 'contactCert',
    args: ['-e', 'contactRun', run, '-e', 'contactPin', pin]
  })
  for (const step of ['Photo survived editing', 'Contact conflict kept server copy', 'Picked and confirmed contact photo']) {
    expect(output).toContain(step + ' ' + run)
  }
  const after = await dav.list(book)
  expect(Object.keys(after)).toHaveLength(2)
  const edited = after[existing]
  expect(edited).toContain('VERSION:4.0')
  expect(edited).toContain('X-APP-NOTE:unchanged')
  expect(edited).not.toContain('PHOTO')
  expect(edited).not.toContain('X-ABLabel')
  expect(edited).not.toContain(example.first)
  expect(parseCard(edited)).toMatchObject({
    uid: template.uid, name: example.name, org: 'Edited organisation', notes: 'Server version',
    emails: [example.second], phones: [example.phone, example.otherPhone]
  })
  expect(cardExtras(edited)).toEqual({ birthday: example.birthday, photo: '' })
  const created = Object.entries(after).find(([href]) => href !== existing)![1]
  expect(created).toContain('VERSION:3.0')
  expect(created).toContain('BDAY:2001-05-06')
  const fields = parseCard(created)
  expect(fields).toMatchObject({
    name: 'Selected photo', emails: [example.first, example.second], phones: [example.phone, example.otherPhone]
  })
  expect(fields.uid).not.toBe(template.uid)
  expect(fields.uid).toBeTruthy()
  const { birthday, photo } = cardExtras(created)
  expect(birthday).toBe(example.birthday)
  expect(photo).toMatch(/^data:image\/jpeg;base64,/)
  expect(photo.length).toBeLessThanOrEqual(40_000)
  const data = Buffer.from(photo.split(',')[1], 'base64')
  expect(data.subarray(0, 3).toString('hex')).toBe('ffd8ff')
  expect(data.subarray(-2).toString('hex')).toBe('ffd9')
})
