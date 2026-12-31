import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { requireDeviceStack, runDevice } from './android-device'
import { Dav, ics } from './dav'
import { DAV_PORT } from './fixtures'
import contract from '../../docs/contracts/dav-offline.json' with { type: 'json' }

type Phase = 'contact' | 'event' | 'task' | 'storage' | 'access' | 'parallel'

function setup() {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('offline-' + run)
  return { dav, run, pin }
}

function observeDav() {
  const writes: { method: string, path: string, conditional: boolean }[] = []
  let invalid = false
  return {
    output() {},
    watch(app: import('node:net').Socket) {
      let request = true
      let line = ''
      let skip = 0
      let length = 0
      let conditional = false
      let write: typeof writes[number] | undefined
      let ignored = false
      app.on('data', (chunk: Buffer) => {
        for (let i = 0; i < chunk.length && !invalid; i++) {
          if (skip > 0) {
            const count = Math.min(skip, chunk.length - i)
            skip -= count
            i += count - 1
            continue
          }
          if (chunk[i] === 13) continue
          if (chunk[i] !== 10) {
            if (ignored) continue
            if (chunk[i] === 58 && !request && !/^(?:content-length|if-match|transfer-encoding)$/i.test(line)) {
              ignored = true
              continue
            }
            if (line.length >= 2048) invalid = true
            else line += String.fromCharCode(chunk[i])
            continue
          }
          if (request) {
            const parts = /^([A-Z]+) (\/\S*) HTTP\/1\.[01]$/.exec(line)
            if (!parts) {
              invalid = true
              return
            }
            if (!['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT'].includes(parts[1])) {
              write = { method: parts[1], path: parts[2], conditional: false }
              writes.push(write)
            }
            request = false
          } else if (!line && !ignored) {
            if (write) write.conditional = conditional
            write = undefined
            skip = length
            request = true
            conditional = false
            length = 0
          } else if (/^content-length:/i.test(line)) {
            length = Number(line.slice(line.indexOf(':') + 1))
            if (!Number.isSafeInteger(length) || length < 0) invalid = true
          } else if (/^transfer-encoding:/i.test(line)) {
            invalid = true
          } else if (/^if-match:/i.test(line)) {
            conditional = /^if-match:\s*"[^"]+"\s*$/i.test(line)
          }
          line = ''
          ignored = false
        }
      })
    },
    verify(path?: string) {
      expect(invalid).toBe(false)
      expect(writes).toEqual(path ? [{ method: 'PUT', path, conditional: true }] : [])
    },
  }
}

async function journey(phase: Phase, final: string, checkpoint?: string) {
  const { dav, run, pin } = setup()
  const { contact, event, task, extra } = contract
  const observe = observeDav()
  const data = Buffer.from(JSON.stringify(contract)).toString('base64url')
  if (data.length > 8192) throw new Error('Offline contract is too large')
  async function seedTask() {
    const collection = await dav.mkcalendar(task.slug, task.display, 'VTODO')
    const path = collection + task.file
    await dav.put(path, [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN', 'BEGIN:VTODO', 'UID:' + task.uid,
      'DTSTAMP:20260101T000000Z', 'SUMMARY:' + task.title, 'DESCRIPTION:' + task.notes, extra,
      'END:VTODO', 'END:VCALENDAR', '',
    ].join('\r\n'), 'text/calendar')
    return collection
  }
  const taskBook = phase === 'parallel' ? await seedTask() : null
  const taskBefore = taskBook ? await dav.list(taskBook) : null
  let collection = ''
  let path = ''
  if (phase === 'contact' || phase === 'access' || phase === 'parallel') {
    collection = await dav.mkaddressbook(contact.slug, contact.display)
    path = collection + contact.file
    await dav.put(path, [
      'BEGIN:VCARD', 'VERSION:3.0', 'UID:' + contact.uid, 'FN:' + contact.title, 'EMAIL:' + contact.email,
      'NOTE:' + contact.notes, extra, 'END:VCARD', '',
    ].join('\r\n'), 'text/vcard')
  } else if (phase === 'event') {
    collection = await dav.mkcalendar(event.slug, event.display)
    path = collection + event.file
    await dav.put(path, ics(event.uid, [
      'DTSTART:20270203T090000Z', 'DTEND:20270203T093000Z', 'SUMMARY:' + event.title, extra,
    ]), 'text/calendar')
  } else if (phase === 'task') {
    collection = await seedTask()
    path = collection + task.file
  }
  const before = phase === 'storage' ? null : await dav.list(collection)
  if (before) expect(Object.keys(before)).toEqual([path])
  const output = await runDevice({
    name: 'OfflineDavDeviceTest', provider: DAV_PORT, port: 'tcp:19985', certificate: 'offlineCert',
    args: ['-e', 'offlineRun', run, '-e', 'offlinePin', pin, '-e', 'offlinePhase', phase, '-e', 'offlineData', data],
    observe,
  })
  expect(output).toContain(final + ' ' + run)
  if (phase === 'storage') {
    observe.verify()
    return
  }
  if (phase === 'access') {
    expect(output).toContain('Local copy during live refresh ' + run)
    expect(output).toContain('Password error visible ' + run)
    observe.verify()
    expect(await dav.collections()).toEqual([collection])
    expect(await dav.list(collection)).toEqual(before)
    return
  }
  expect(output).toContain('Offline changes saved ' + run)
  expect(output).toContain(checkpoint + ' ' + run)
  observe.verify(path)
  if (taskBook) {
    expect((await dav.collections()).sort()).toEqual([collection, taskBook].sort())
    expect(Object.keys(taskBefore!)).toEqual([taskBook + task.file])
    expect(await dav.list(taskBook)).toEqual(taskBefore)
  } else {
    expect(await dav.collections()).toEqual([collection])
  }
  const objects = await dav.list(collection)
  expect(Object.keys(objects)).toEqual([path])
  const lines = objects[path].replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const property = (name: string, value: string) => {
    const values = lines.filter(line => line.startsWith(name + ':') || line.startsWith(name + ';'))
    expect(values.map(line => line.slice(line.indexOf(':') + 1))).toEqual([value])
  }
  expect(lines).toContain(extra)
  property('UID', contract[phase === 'parallel' ? 'contact' : phase].uid)
  if (phase === 'contact' || phase === 'parallel') {
    expect(lines).toContain('BEGIN:VCARD')
    property('FN', contact.edited)
    property('EMAIL', contact.email)
    property('NOTE', contact.newNotes.replaceAll(',', '\\,'))
  } else if (phase === 'event') {
    expect(lines).toContain('BEGIN:VEVENT')
    property('DTSTART', '20270203T090000Z')
    property('DTEND', '20270203T093000Z')
    property('SUMMARY', event.remote)
  } else {
    expect(lines).toContain('BEGIN:VTODO')
    property('SUMMARY', task.edited)
    property('DESCRIPTION', task.newNotes)
  }
}

test('Android edits a contact offline and verifies a lost receipt without a second write', async () => {
  await journey('contact', 'Offline contact confirmed', 'Offline receipt missing')
})

test('Android keeps the local calendar edit and the concurrent server version until discard', async () => {
  await journey('event', 'Offline conflict confirmed', 'Offline transfer paused')
})

test('Android keeps an offline task edit across lock and removes only the local copy after upload', async () => {
  await journey('task', 'Offline task confirmed', 'Offline task locked')
})

test('Android protects offline copies from stale edits, different accounts, tampering and lock', async () => {
  await journey('storage', 'Offline storage confirmed')
})

test('Android opens an offline copy during manual refresh and after a locked password check', async () => {
  await journey('access', 'Local copy after interrupted password change')
})

test('Android saves an offline task after unlock during a pending contact transfer', async () => {
  await journey('parallel', 'Separate DAV transfers confirmed', 'Task saved before contact receipt')
})
