import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { requireDeviceStack, runDevice } from './android-device'
import { observeDav } from './android-dav-observer'
import { Dav, ics } from './dav'
import { DAV_PORT } from './fixtures'
import contract from '../../docs/contracts/calendar-series.json' with { type: 'json' }

const { master, simple, control, changed, override } = contract

function calendar(entry: typeof control, rule?: string, excluded?: string, detached = false) {
  const parent = ics(entry.uid, [
    'SUMMARY:' + entry.title, 'DTSTART:' + entry.start, 'DTEND:' + entry.end, 'CATEGORIES:Retained',
    ...(rule ? ['RRULE:' + rule] : []), ...(excluded ? ['EXDATE:' + excluded] : [])
  ])
  if (!detached) return parent
  const alternate = ics(entry.uid, [
    'SUMMARY:' + override.title, 'RECURRENCE-ID:' + override.recurrenceId,
    'DTSTART:' + override.start, 'DTEND:' + override.end
  ])
  return parent.replace('END:VCALENDAR', alternate.slice(alternate.indexOf('BEGIN:VEVENT')).trimEnd())
}

async function revision(dav: Dav, path: string) {
  const result = await dav.req('PROPFIND', path,
    '<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>',
    { Depth: '0', 'Content-Type': 'application/xml' })
  expect(result.status).toBe(207)
  const tags = [...result.text.matchAll(/<(?:\w+:)?getetag>([^<]+)<\/(?:\w+:)?getetag>/gi)]
  expect(tags.length).toBe(1)
  const etag = tags[0][1].trim().replaceAll('&quot;', '"')
  expect(/^"[!#-~]{1,512}"$/.test(etag)).toBe(true)
  return etag
}

function components(text: string) {
  const source = text.replace(/\r?\n[ \t]/g, '').replaceAll('\r\n', '\n')
  const entries = [...source.matchAll(/^BEGIN:VEVENT\n([\s\S]*?)^END:VEVENT$/gm)]
  return entries.map(entry => entry[1].trimEnd().split('\n').sort())
}

test('Android moves both calendar series, keeps the changed appointment and deleted dates, then confirms deletion of the whole series', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('series-' + run)
  const folder = await dav.mkcalendar(contract.slug, contract.display)
  const path = (uid: string) => folder + uid + '.ics'
  const mainPath = path(master.uid)
  const simplePath = path(simple.uid)
  const controlPath = path(control.uid)
  await dav.put(simplePath, calendar(simple, simple.rule, simple.excluded), 'text/calendar')
  await dav.put(mainPath, calendar(master, master.rule, master.excluded, true), 'text/calendar')
  await dav.put(controlPath, calendar(control), 'text/calendar')
  const before = await dav.list(folder)
  const paths = [simplePath, mainPath, controlPath]
  expect(Object.keys(before).sort().join() === [...paths].sort().join()).toBe(true)
  const data = Buffer.from(JSON.stringify(contract)).toString('base64url')
  async function phase(action: 'edit' | 'delete') {
    const observe = observeDav()
    const output = await runDevice({
      name: 'SeriesDeviceTest', provider: DAV_PORT, port: 'tcp:19967', certificate: 'seriesCert',
      args: ['-e', 'seriesRun', run, '-e', 'seriesPin', pin, '-e', 'seriesPhase', action, '-e', 'seriesData', data],
      observe,
    })
    expect(output.includes('Verified series ' + action + ' ' + run)).toBe(true)
    return observe
  }
  const first = await revision(dav, simplePath)
  const second = await revision(dav, mainPath)
  const untouched = await revision(dav, controlPath)
  const edits = await phase('edit')
  edits.series([{ method: 'PUT', path: simplePath, etag: first }, { method: 'PUT', path: mainPath, etag: second }])
  const edited = await dav.list(folder)
  expect(Object.keys(edited).sort().join() === [...paths].sort().join()).toBe(true)
  expect(edited[controlPath] === before[controlPath]).toBe(true)
  const simpleTag = await revision(dav, simplePath)
  const mainTag = await revision(dav, mainPath)
  expect(simpleTag !== first && mainTag !== second && await revision(dav, controlPath) === untouched).toBe(true)
  function checkSeries(source: string, entry: typeof simple | typeof master, start: string, end: string, excluded: string) {
    const events = components(source)
    const original = events.filter(lines => !lines.some(line => line.startsWith('RECURRENCE-ID')))
    expect(original.length).toBe(1)
    const fields = original[0].filter(line => /^(?:UID|SUMMARY|DTSTART|DTEND|CATEGORIES|RRULE|EXDATE|RDATE|EXRULE)[;:]/.test(line))
    expect(fields.join() === [
      'UID:' + entry.uid, 'SUMMARY:' + ('renamed' in entry ? entry.renamed : entry.title),
      'DTSTART:' + start, 'DTEND:' + end, 'RRULE:' + entry.rule, 'EXDATE:' + excluded, 'CATEGORIES:Retained'
    ].sort().join()).toBe(true)
    return events.filter(lines => lines !== original[0])
  }
  expect(checkSeries(edited[simplePath], simple, simple.nextStart, simple.nextEnd, simple.nextExcluded).length).toBe(0)
  const detached = checkSeries(edited[mainPath], master, changed.start, changed.end, changed.excluded)
  expect(detached.length).toBe(1)
  const old = components(before[mainPath]).find(lines => lines.includes('RECURRENCE-ID:' + override.recurrenceId))
  if (!old) throw Error('Missing initial detached occurrence')
  expect(detached[0].join() === old.map(line =>
    line === 'RECURRENCE-ID:' + override.recurrenceId ? 'RECURRENCE-ID:' + changed.recurrenceId : line).sort().join()).toBe(true)
  expect([
    'UID:' + master.uid, 'SUMMARY:' + override.title, 'DTSTART:' + override.start, 'DTEND:' + override.end
  ].every(line => detached[0].includes(line))).toBe(true)
  const deletion = await phase('delete')
  deletion.series([{ method: 'DELETE', path: mainPath, etag: mainTag }])
  const after = await dav.list(folder)
  expect(Object.keys(after).sort().join() === [simplePath, controlPath].sort().join()).toBe(true)
  expect(after[simplePath] === edited[simplePath] && after[controlPath] === before[controlPath]).toBe(true)
  expect(await revision(dav, simplePath) === simpleTag && await revision(dav, controlPath) === untouched).toBe(true)
  expect((await dav.req('GET', mainPath)).status).toBe(404)
})
