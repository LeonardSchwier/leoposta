import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { requireDeviceStack, runDevice, verifyDocumentPicker } from './android-device'
import { Dav, ics } from './dav'
import { DAV_PORT } from './fixtures'

const cases = {
  Contact: 'Android imports and exports vCards with live DAV data and keeps existing entries',
  Event: 'Android imports and exports calendar events with live DAV data and keeps existing entries'
}

for (const kind of ['Contact', 'Event'] as const) {
  const card = kind === 'Contact'
  test(cases[kind], async () => {
    requireDeviceStack()
    const run = randomBytes(8).toString('hex')
    if (card) await verifyDocumentPicker(run)
    const dav = new Dav('files-' + run)
    const folder = card ? await dav.mkaddressbook('contacts', 'Contacts') : await dav.mkcalendar('events', 'Calendar')
    if (card) {
      await dav.put(folder + 'existing.vcf', 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:existing\r\nFN:Original\r\nEND:VCARD\r\n', 'text/vcard')
    } else {
      await dav.put(folder + 'existing.ics', ics('existing', ['DTSTART;VALUE=DATE:19990101', 'SUMMARY:Original']), 'text/calendar')
    }
    const before = await dav.list(folder)
    expect(Object.values(before)).toHaveLength(1)
    const output = await runDevice({
      name: 'DavFileTest', provider: DAV_PORT, port: 'tcp:19995', certificate: 'davCert',
      args: ['-e', 'davRun', run, '-e', 'davKind', kind]
    })
    expect(output).toContain('DAV UI thread verified ' + run)
    expect(output).toContain('DAV files verified ' + run)
    const after = await dav.list(folder)
    expect(Object.values(after)).toHaveLength(4)
    for (const [url, original] of Object.entries(before)) expect(after[url]).toBe(original)
    const content = Object.values(after).join('').replace(/\r?\n[ \t]/g, '')
    for (const uid of ['existing', 'first-' + run, 'second-' + run, 'later']) {
      expect(content.split(/\r?\n/).filter(line => line === 'UID:' + uid)).toHaveLength(1)
    }
    expect(content).toContain(card ? 'FN:Test Grün' : 'SUMMARY:Test Grün')
    expect(content).toContain(card ? 'EMAIL:fixture@example.test' : 'DTSTART;VALUE=DATE:20261015')
    expect(content).not.toContain('Replacement')
  })
}
