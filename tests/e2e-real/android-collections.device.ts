import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { requireDeviceStack, runDevice } from './android-device'
import { Dav, ics } from './dav'
import { DAV_PORT } from './fixtures'
import { extractComponents } from '../../server/lib/davCollections.js'
import { extractResponseSet } from '../../server/lib/dav.js'
import contract from '../../docs/contracts/dav-selection.json' with { type: 'json' }

const [originalBook, replacementBook] = contract.books
const [originalCalendar, replacementCalendar] = contract.calendars

async function checkWrite(dav: Dav, folder: string, component: 'VCARD' | 'VEVENT' | 'VTODO', title: string) {
  const objects = await dav.list(folder)
  const paths = Object.keys(objects)
  expect(paths).toHaveLength(1)
  expect(paths[0].startsWith(folder)).toBe(true)
  const lines = objects[paths[0]].replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  expect(lines).toContain('BEGIN:' + component)
  const field = component === 'VCARD' ? 'FN:' : 'SUMMARY:'
  expect(lines.filter(line => line.startsWith(field))).toEqual([field + title])
}

async function seedEvent(dav: Dav, calendar: string) {
  await dav.put(calendar + 'original.ics', ics('original-event', [
    'DTSTART:20270103T110000Z', 'DTEND:20270103T120000Z', 'SUMMARY:Original appointment',
  ]), 'text/calendar')
  return dav.list(calendar)
}

async function createdList(dav: Dav, before: string[]) {
  const after = await dav.collections()
  expect(after).toHaveLength(before.length + 1)
  const created = after.filter(href => !before.includes(href))
  expect(created).toHaveLength(1)
  const [folder] = created
  expect(folder.startsWith(dav.base)).toBe(true)
  expect(folder.slice(dav.base.length)).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/$/)
  const properties = await dav.req('PROPFIND', folder,
    '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:displayname/><c:supported-calendar-component-set/></d:prop></d:propfind>',
    { Depth: '0', 'Content-Type': 'application/xml' })
  expect(properties.status).toBe(207)
  const entries = extractResponseSet(properties.text)
  expect(entries).toHaveLength(1)
  expect(entries[0].displayname).toBe(contract.name)
  expect(entries[0].href).toBe(folder)
  expect([...extractComponents(properties.text).get(folder)]).toEqual(['VTODO'])
  return folder
}

function setup() {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('collections-' + run)
  const launch = async (phase: 'defaults' | 'lists' | 'lock', markers: string[]) => {
    const output = await runDevice({
      name: 'DavCollectionsTest', provider: DAV_PORT, port: 'tcp:19986', certificate: 'collectionCert',
      args: ['-e', 'collectionRun', run, '-e', 'collectionPin', pin, '-e', 'collectionPhase', phase,
        '-e', 'collectionData', Buffer.from(JSON.stringify(contract)).toString('base64url')],
    })
    for (const marker of markers) expect(output).toContain(marker + ' ' + run)
  }
  return { dav, launch }
}

test('Android switches the default address book and event calendar and writes to the selected collections only', async () => {
  const { dav, launch } = setup()
  const home = await dav.mkaddressbook(originalBook.slug, originalBook.name)
  const colleagues = await dav.mkaddressbook(replacementBook.slug, replacementBook.name)
  const personal = await dav.mkcalendar(originalCalendar.slug, originalCalendar.name)
  const work = await dav.mkcalendar(replacementCalendar.slug, replacementCalendar.name)
  await dav.put(home + 'original.vcf', [
    'BEGIN:VCARD', 'VERSION:3.0', 'UID:original-card', 'FN:Original Person', 'N:Person;Original;;;', 'END:VCARD', '',
  ].join('\r\n'), 'text/vcard')
  const oldBook = await dav.list(home)
  const oldCalendar = await seedEvent(dav, personal)
  const unavailable = await dav.mkaddressbook('unavailable', 'Unavailable')
  expect(await dav.list(colleagues)).toEqual({})
  expect(await dav.list(work)).toEqual({})
  expect(await dav.list(unavailable)).toEqual({})
  await launch('defaults', ['Selection cancelled', 'Collection defaults saved'])
  await checkWrite(dav, colleagues, 'VCARD', contract.contact)
  await checkWrite(dav, work, 'VEVENT', contract.event)
  expect(await dav.list(home)).toEqual(oldBook)
  expect(await dav.list(personal)).toEqual(oldCalendar)
  expect(await dav.list(unavailable)).toEqual({})
  expect((await dav.collections()).sort()).toEqual([home, colleagues, unavailable, personal, work].sort())
})

test('Android switches task lists and creates a named VTODO collection without changing the event calendar', async () => {
  const { dav, launch } = setup()
  const calendar = await dav.mkcalendar(originalCalendar.slug, originalCalendar.name)
  const events = await seedEvent(dav, calendar)
  const [first, second] = contract.tasks
  const garden = await dav.mkcalendar(first.slug, first.name, 'VTODO')
  const household = await dav.mkcalendar(second.slug, second.name, 'VTODO')
  expect(await dav.list(garden)).toEqual({})
  expect(await dav.list(household)).toEqual({})
  const before = await dav.collections()
  expect(before.sort()).toEqual([calendar, garden, household].sort())

  await launch('lists', ['Task lists switched', 'VTODO collection created'])
  const folder = await createdList(dav, before)
  await checkWrite(dav, garden, 'VTODO', contract.firstTask)
  await checkWrite(dav, household, 'VTODO', contract.secondTask)
  await checkWrite(dav, folder, 'VTODO', contract.newTask)
  expect(await dav.list(calendar)).toEqual(events)
})

test('Android locks after the first list is created and never replays the creation on unlock', async () => {
  const { dav, launch } = setup()
  const calendar = await dav.mkcalendar(originalCalendar.slug, originalCalendar.name)
  const events = await seedEvent(dav, calendar)
  const before = await dav.collections()
  expect(before).toEqual([calendar])

  await launch('lock', ['Creation interrupted', 'Created list recovered'])
  const folder = await createdList(dav, before)
  expect(await dav.list(folder)).toEqual({})
  expect(await dav.list(calendar)).toEqual(events)
})
