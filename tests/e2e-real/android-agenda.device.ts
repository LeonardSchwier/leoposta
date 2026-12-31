import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { requireDeviceStack, runDevice } from './android-device'
import { observeDav } from './android-dav-observer'
import { Dav, ics } from './dav'
import { DAV_PORT } from './fixtures'
import contract from '../../docs/contracts/calendar-views.json' with { type: 'json' }

const { create, events, focus, move, resize } = contract

function eventLines(raw: string) {
  const lines = raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const start = lines.indexOf('BEGIN:VEVENT')
  const end = lines.indexOf('END:VEVENT')
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  expect(lines.lastIndexOf('BEGIN:VEVENT')).toBe(start)
  expect(lines.lastIndexOf('END:VEVENT')).toBe(end)
  return lines.slice(start + 1, end)
}

function times(lines: string[]) {
  return lines.filter(line => /^DT(?:START|END)[;:]/.test(line)).sort()
}

async function setup(phase: 'views' | 'conflict') {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('agenda-' + run)
  const folder = await dav.mkcalendar(contract.slug, contract.display)
  const path = (uid: string) => folder + uid + '.ics'
  for (const event of events) {
    const suffix = event.start.length === 8 ? ';VALUE=DATE' : ''
    await dav.put(path(event.uid), ics(event.uid, [
      'SUMMARY:' + event.title, 'DTSTART' + suffix + ':' + event.start, 'DTEND' + suffix + ':' + event.end, 'CATEGORIES:Retained',
    ]), 'text/calendar')
  }
  const extraDate = phase === 'conflict'
  const expected = events.map(event => path(event.uid))
  if (extraDate) {
    const uid = 'extra-date'
    await dav.put(path(uid), ics(uid, [
      'SUMMARY:Other date', 'DTSTART:20270209T090000', 'DTEND:20270209T100000', 'RDATE:20270210T170000',
    ]), 'text/calendar')
    expected.push(path(uid))
  }
  const before = await dav.list(folder)
  expect(Object.keys(before).sort()).toEqual(expected.sort())
  const data = Buffer.from(JSON.stringify({ ...contract, extraDate })).toString('base64url')
  if (data.length > 8192) throw new Error('Calendar contract is too large')
  const observe = observeDav()
  const output = await runDevice({
    name: 'AgendaDeviceTest', provider: DAV_PORT, port: 'tcp:19984', certificate: 'agendaCert',
    args: ['-e', 'agendaRun', run, '-e', 'agendaPin', pin, '-e', 'agendaPhase', phase, '-e', 'agendaData', data],
    observe,
  })
  const after = await dav.list(folder)
  const edited = path(move.uid)
  for (const [href, original] of Object.entries(before)) if (href !== edited) expect(after[href]).toBe(original)
  const lines = eventLines(after[edited])
  expect(lines).toEqual(expect.arrayContaining(['UID:' + move.uid, 'CATEGORIES:Retained']))
  return { before, after, edited, lines, observe, marker: (step: string) => expect(output).toContain(step + ' ' + run) }
}

test('Android browses the five calendar views and creates, moves and resizes timed events through CalDAV', async () => {
  const { before, after, edited, lines, observe, marker } = await setup('views')
  marker('Calendar views verified')
  marker('Hour created')
  marker('Timed event moved')
  marker('Timed event resized')
  const added = Object.keys(after).filter(href => !Object.hasOwn(before, href))
  expect(added).toHaveLength(1)
  const lunch = eventLines(after[added[0]])
  expect(lunch).toContain('SUMMARY:' + create.title)
  expect(lunch.filter(line => line.startsWith('UID:'))).toHaveLength(1)
  const local = (minutes: number) => focus.replaceAll('-', '') + 'T' +
    String(Math.floor(minutes / 60)).padStart(2, '0') + String(minutes % 60).padStart(2, '0') + '00'
  expect(times(lunch)).toEqual(['DTEND:' + local(create.hour * 60 + create.duration), 'DTSTART:' + local(create.hour * 60)])
  const original = events.find(event => event.uid === move.uid)!
  expect(lines).toContain('SUMMARY:' + original.title)
  expect(times(lines)).toEqual(['DTEND:' + resize.end, 'DTSTART:' + resize.start])
  observe.sequence([{ path: added[0], create: true }, { path: edited, create: false }, { path: edited, create: false }])
})

test('Android discards calendar previews on lock and protects a concurrent server edit', async () => {
  const { before, after, edited, lines, observe, marker } = await setup('conflict')
  marker('Series actions cancelled')
  marker('Preview cleared on lock')
  marker('Stale time change refused')
  expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort())
  expect(lines).toContain('SUMMARY:Other client')
  expect(times(lines)).toEqual(times(eventLines(before[edited])))
  observe.sequence([{ path: edited, create: false }, { path: edited, create: false }])
})
