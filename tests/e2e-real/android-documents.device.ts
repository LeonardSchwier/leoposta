import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cardExtras } from '../../src/lib/vcf'
import { requireDeviceStack, runDevice } from './android-device'
import { DAV_PORT } from './fixtures'
import { Dav } from './dav'

const titles = {
  Contact: 'Android opens a real VCF, stays locked after cancellation and exports a fresh address book through DocumentsUI',
  Event: 'Android opens a real ICS and exports the latest calendar through DocumentsUI after system confirmation'
}

for (const kind of ['Contact', 'Event'] as const) {
  test(titles[kind], async () => {
    requireDeviceStack()
    const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
    if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
    const run = randomBytes(8).toString('hex')
    const dav = new Dav('documents-' + run)
    const card = kind === 'Contact'
    const collection = card ? await dav.mkaddressbook('contacts', 'Contacts') : await dav.mkcalendar('events', 'Calendar')
    expect(Object.keys(await dav.list(collection))).toHaveLength(0)
    const output = await runDevice({
      name: 'NativeDocumentsTest', provider: DAV_PORT, port: 'tcp:19993', certificate: 'documentCert',
      args: ['-e', 'documentRun', run, '-e', 'documentKind', kind, '-e', 'documentPin', pin]
    })
    if (card) expect(output).toContain('Import held after cancellation ' + run)
    for (const step of ['Import required confirmation', 'Locked export was empty', 'Native export included late changes', 'Temporary documents removed']) {
      expect(output).toContain(step + ' ' + run)
    }
    const records = Object.values(await dav.list(collection))
    expect(records).toHaveLength(2)
    const field = card ? 'FN:' : 'SUMMARY:'
    for (const [prefix, title] of [['selected', 'Ausgewählt'], ['later', 'Nach der Auswahl']]) {
      const match = records.filter(record => record.split(/\r?\n/).includes('UID:' + prefix + '-' + run))
      expect(match).toHaveLength(1)
      const content = match[0].replace(/\r?\n[ \t]/g, '')
      expect(content).toContain(field + title)
      if (card) {
        const { photo } = JSON.parse(readFileSync('docs/contracts/contact-fields.json', 'utf8'))
        expect(cardExtras(content).photo).toBe(photo)
      }
      expect(content).toContain(card ? 'EMAIL:system@example.test' : 'DTSTART;VALUE=DATE:20261015')
    }
  })
}
