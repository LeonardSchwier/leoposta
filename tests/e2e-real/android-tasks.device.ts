import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { requireDeviceStack, runDevice } from './android-device'
import { Dav } from './dav'
import { DAV_PORT } from './fixtures'
import contract from '../../docs/contracts/task-details.json' with { type: 'json' }

const todo = (uid: string, lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN', 'BEGIN:VTODO', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...lines, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n')

test('Android advances a weekly task, reopens and adds steps, changes an end reminder and keeps a concurrent edit', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('tasks-' + run)
  const list = await dav.mkcalendar('garden', 'Garden', 'VTODO')
  const task = contract.cases.find(entry => entry.uid === 'plant-care')!
  const description = 'DESCRIPTION:' + task.notes!.replaceAll(',', '\\,')
  const parent = todo(task.uid, [
    `SUMMARY:${task.summary}`, description, `DTSTART;VALUE=DATE:${task.start}`, `DUE;VALUE=DATE:${task.due}`,
    `RRULE:${task.rule}`, 'STATUS:NEEDS-ACTION', 'SEQUENCE:7', ...task.extra,
  ])
  const relation = `RELATED-TO;RELTYPE=PARENT:${task.uid}`
  const child = todo('fill-pot', [
    'SUMMARY:Fill pot', relation, 'STATUS:COMPLETED', 'PERCENT-COMPLETE:100', 'COMPLETED:20260202T080000Z',
  ])
  await dav.put(`${list}plants.ics`, parent, 'text/calendar')
  await dav.put(`${list}pot.ics`, child, 'text/calendar')
  await dav.put(list + 'pause.ics', todo('resting', [
    'SUMMARY:Rest for today', relation, 'STATUS:COMPLETED', 'PERCENT-COMPLETE:100', 'COMPLETED:20260202T080000Z',
  ]), 'text/calendar')
  await dav.put(list + 'import.ics', todo('legacy', [
    'SUMMARY:Imported', 'STATUS:NEEDS-ACTION', 'PERCENT-COMPLETE:100', 'COMPLETED:20260201T160000Z', 'DESCRIPTION:Before',
  ]), 'text/calendar')
  await dav.put(list + 'discard.ics', todo('delete-parent', ['SUMMARY:Discard parent', 'STATUS:NEEDS-ACTION']), 'text/calendar')
  await dav.put(list + 'discard-step.ics', todo('delete-step', [
    'SUMMARY:Discard step', 'STATUS:NEEDS-ACTION', 'RELATED-TO;RELTYPE=PARENT:delete-parent',
  ]), 'text/calendar')
  expect(Object.keys(await dav.list(list))).toHaveLength(6)

  const output = await runDevice({
    name: 'TaskDetailsDeviceTest', provider: DAV_PORT, port: 'tcp:19989', certificate: 'taskCert',
    args: ['-e', 'taskRun', run, '-e', 'taskPin', pin],
  })
  for (const marker of ['Note preserved completion', 'Partial result retained', 'Weekly occurrence advanced', 'Step and reminder saved', 'Stale task edit refused', 'Parent and direct step deleted']) {
    expect(output).toContain(marker + ' ' + run)
  }

  const resources = await dav.list(list)
  expect(Object.keys(resources)).toHaveLength(5)
  const lines = (raw: string) => raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const properties = (rows: string[], name: string) => rows.filter(row => row.startsWith(name + ':') || row.startsWith(name + ';'))
  for (const [path, raw] of Object.entries(resources)) {
    const rows = lines(raw)
    expect(rows.filter(row => row === 'BEGIN:VTODO')).toHaveLength(1)
    const legacy = path === list + 'import.ics'
    const refused = path === list + 'pause.ics'
    expect(properties(rows, 'STATUS')).toEqual([refused ? 'STATUS:COMPLETED' : 'STATUS:NEEDS-ACTION'])
    expect(properties(rows, 'COMPLETED')).toEqual(legacy ? ['COMPLETED:20260201T160000Z'] : refused ? ['COMPLETED:20260202T080000Z'] : [])
    expect(properties(rows, 'PERCENT-COMPLETE')).toEqual(legacy || refused ? ['PERCENT-COMPLETE:100'] : [])
    if (legacy || refused) {
      expect(properties(rows, 'UID')).toEqual([legacy ? 'UID:legacy' : 'UID:resting'])
      expect(properties(rows, 'DESCRIPTION')).toEqual([legacy ? 'DESCRIPTION:After' : 'DESCRIPTION:Keep this step'])
      expect(properties(rows, 'RELATED-TO')).toEqual(refused ? [relation] : [])
    }
    expect(raw).not.toContain('Discard parent')
    expect(raw).not.toContain('Discard step')
  }
  const saved = lines(resources[list + 'plants.ics'])
  expect(properties(saved, 'UID')).toEqual(['UID:' + task.uid])
  expect(properties(saved, 'SUMMARY')).toEqual(['SUMMARY:' + task.summary])
  expect(properties(saved, 'DTSTART')).toEqual(['DTSTART;VALUE=DATE:' + task.next])
  expect(properties(saved, 'DUE')).toEqual(['DUE;VALUE=DATE:' + task.nextDue])
  expect(properties(saved, 'RRULE')).toEqual(['RRULE:FREQ=WEEKLY;COUNT=' + task.remaining])
  const alarm = saved.indexOf('BEGIN:VALARM')
  expect(saved.filter(line => line === 'BEGIN:VALARM')).toHaveLength(1)
  expect(properties(saved.slice(0, alarm), 'DESCRIPTION')).toEqual(['DESCRIPTION:Server version'])
  expect(properties(saved.slice(alarm, saved.indexOf('END:VALARM')), 'DESCRIPTION')).toEqual(['DESCRIPTION:Leave alarm text alone'])
  expect(properties(saved, 'TRIGGER')).toEqual(['TRIGGER;RELATED=END:-PT30M'])
  for (const line of task.extra.filter(line => !line.startsWith('TRIGGER'))) expect(saved).toContain(line)

  const reopened = lines(resources[list + 'pot.ics'])
  expect(properties(reopened, 'UID')).toEqual(['UID:fill-pot'])
  expect(properties(reopened, 'SUMMARY')).toEqual(['SUMMARY:Fill pot'])
  const known = ['plants', 'pot', 'pause', 'import'].map(name => list + name + '.ics')
  const added = lines(Object.entries(resources).find(([href]) => !known.includes(href))![1])
  expect(properties(added, 'SUMMARY')).toEqual(['SUMMARY:Check soil'])
  expect(properties(added, 'UID')).toEqual([expect.stringMatching(/^UID:\S+$/)])
  expect(['UID:' + task.uid, 'UID:fill-pot', 'UID:resting', 'UID:legacy', 'UID:delete-parent', 'UID:delete-step']).not.toContain(properties(added, 'UID')[0])
  for (const step of [reopened, added]) expect(properties(step, 'RELATED-TO')).toEqual([relation])
})

test('Android locks after the parent deletion, leaves the step untouched and requires review after unlock', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('stop-' + run)
  const list = await dav.mkcalendar('list', 'List', 'VTODO')
  await dav.put(list + 'parent.ics', todo('away', ['SUMMARY:Parent', 'STATUS:NEEDS-ACTION']), 'text/calendar')
  await dav.put(list + 'step.ics', todo('stay', [
    'SUMMARY:Remaining', 'STATUS:NEEDS-ACTION', 'RELATED-TO;RELTYPE=PARENT:away',
  ]), 'text/calendar')
  const before = await dav.list(list)
  expect(Object.keys(before)).toHaveLength(2)
  expect(before[list + 'step.ics']).toContain('UID:stay')
  const output = await runDevice({
    name: 'TaskLockTest', provider: DAV_PORT, port: 'tcp:19989', certificate: 'taskCert',
    args: ['-e', 'taskRun', run, '-e', 'taskPin', pin],
  })
  expect(output).toContain('Stopped after parent receipt ' + run)
  expect(await dav.list(list)).toEqual({ [list + 'step.ics']: before[list + 'step.ics'] })
})
