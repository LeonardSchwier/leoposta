import { expect, test } from '@playwright/test'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { requireDeviceStack, runDevice } from './android-device'
import { observeDav } from './android-dav-observer'
import { Dav } from './dav'
import { DAV_PORT, IMAP_PORT, SMTP_PORT, Mailbox, smtpLog } from './fixtures'
import { appendRaw, rawMessage } from './helpers-reading'

test('Android checks disconnected IMAP, SMTP and contacts, then reconnects without sending or replaying local edits', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const name = 'status-' + run
  const data = readFileSync('docs/contracts/account-status.json')
  const { afterCheck, mail, addressBook } = JSON.parse(data.toString('utf8'))
  const account = new Mailbox(name + '@example.test')
  const large = rawMessage({ self: account.email, subject: 'Listing only', body: ('x'.repeat(980) + '\r\n').repeat(2150) })
  expect(large.length).toBeGreaterThan(2 * 1024 * 1024)
  await appendRaw(account, 'INBOX', [large, rawMessage({ self: account.email, subject: 'On device', body: 'Saved' })])
  const dav = new Dav(name)
  const book = await dav.mkaddressbook('contacts', 'Contacts')
  for (let i = 0; i < addressBook.edits + addressBook.uncertain + addressBook.conflicts; i++) {
    await dav.put(book + i + '.vcf', [
      'BEGIN:VCARD', 'VERSION:3.0', 'UID:check-' + i, 'FN:Check ' + i, 'END:VCARD', ''
    ].join('\r\n'), 'text/vcard')
  }
  async function snapshot() {
    return (await account.messages('INBOX')).map(({ uid, flags, source }) => {
      if (!source) throw Error('Missing source')
      return { uid, flags: flags.slice().sort(), digest: createHash('sha256').update(source).digest('hex') }
    })
  }
  const original = await snapshot()
  expect(original).toHaveLength(mail.listed)
  expect(original.filter(row => !row.flags.includes('\\Seen'))).toHaveLength(afterCheck.unread)
  const cards = await dav.list(book)
  expect(Object.keys(cards)).toHaveLength(3)
  const observe = observeDav()
  const sent = () => smtpLog().filter(row => row.from === account.email).length
  expect(sent()).toBe(0)
  async function inspect(signal?: AbortSignal) {
    expect(await snapshot()).toEqual(original)
    signal?.throwIfAborted()
    expect(await dav.list(book)).toEqual(cards)
    signal?.throwIfAborted()
    expect(sent()).toBe(afterCheck.delivered)
    expect(afterCheck.davWrites).toBe(0)
    observe.verify()
  }
  const result = await runDevice({
    name: 'StatusDeviceTest', certificate: 'statusCert', provider: IMAP_PORT, port: 'tcp:19980',
    smtp: { provider: SMTP_PORT, port: 'tcp:19466' }, dav: { provider: DAV_PORT, port: 'tcp:19979' },
    disconnectMailOn: 'Disconnect account services ' + run,
    reconnect: { connectOn: 'Reconnect account services ' + run, inspect },
    observe,
    args: ['-e', 'statusRun', run, '-e', 'statusPin', pin, '-e', 'statusData', data.toString('base64url')]
  })
  expect(result).toContain('Verified account status ' + run)
  await inspect()
})
