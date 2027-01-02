import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { parseCard } from '../../server/lib/vcf.js'
import { deviceTimeout, requireDeviceStack, runDevice } from './android-device'
import { Dav } from './dav'
import { DAV_PORT, IMAP_PORT, Mailbox, mbox } from './fixtures'

test('Android saves sender and Cc, declines a duplicate and opens only the selected contact mail in Archive', async () => {
  test.setTimeout(deviceTimeout(20 * 60_000))
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const user = `people-${run}@example.test`
  const mailbox = new Mailbox(user)
  const dav = new Dav('people-' + run)
  const book = await dav.mkaddressbook('contacts', 'Contacts')
  expect(await dav.list(book)).toEqual({})
  const sender = 'leonie@example.test'
  const recipient = 'erik@example.test'
  const messages = [
    { folder: 'INBOX', uid: 1, subject: 'Partial mailbox', headers: ['From: extraleonie@example.test'], body: sender },
    {
      folder: 'INBOX', uid: 2, subject: 'Add people',
      headers: [`From: Leonie Muster <${sender}>`, `Cc: Erik Beispiel <${recipient}>`, 'Reply-To: elsewhere@example.test'],
      body: 'Contact source',
    },
    { folder: 'Archive', uid: 1, subject: 'Filed carbon copy', headers: ['From: project@example.test', 'Cc: LEONIE@example.test'], body: 'Filed by the project' },
    { folder: 'Archive', uid: 2, subject: 'Unrelated archived mail', headers: ['From: team@example.test'], body: 'Unrelated' },
    { folder: 'Sent', uid: 1, subject: 'Private copy', headers: [`From: ${user}`, `Bcc: ${sender}`], body: 'Private' },
    { folder: 'Junk', uid: 1, subject: 'Excluded junk', headers: [`From: ${sender}`], body: 'Junk' },
    { folder: 'Trash', uid: 1, subject: 'Excluded trash', headers: [`From: ${sender}`], body: 'Trash' },
  ]
  await mailbox.with(async client => {
    for (const { folder, uid, subject, headers, body } of messages) {
      const raw = [
        ...headers, `To: ${folder === 'Sent' ? 'team@example.test' : user}`, `Subject: ${subject}`,
        `Message-ID: <${run}-${folder}-${uid}@example.test>`, `Date: ${new Date().toUTCString()}`, '', body,
      ].join('\r\n')
      expect(await client.append(mbox(folder), raw, [])).toBeTruthy()
    }
  })
  const checkMail = async (opened: boolean) => {
    for (const folder of new Set(messages.map(message => message.folder))) {
      const actual = await mailbox.messages(folder)
      expect(actual.map(message => ({
        uid: message.uid, subject: message.subject, seen: message.flags.includes('\\Seen'),
      }))).toEqual(messages.filter(message => message.folder === folder).map(({ uid, subject }) => ({
        uid, subject, seen: opened && (subject === 'Add people' || subject === 'Filed carbon copy'),
      })))
    }
  }
  await checkMail(false)
  const output = await runDevice({
    name: 'AddressBookTest', provider: IMAP_PORT, port: 'tcp:19991', certificate: 'addressCert',
    dav: { provider: DAV_PORT, port: 'tcp:19992' },
    args: ['-e', 'addressRun', run, '-e', 'addressPin', pin],
  })
  for (const step of ['Saved sender and recipient', 'Declined duplicate', 'Opened filed contact mail']) {
    expect(output).toContain(step + ' ' + run)
  }
  await checkMail(true)
  const cards = Object.values(await dav.list(book)).map(raw => parseCard(raw))
  expect(cards).toHaveLength(2)
  expect(cards.every(card => card.uid.trim().length > 0)).toBe(true)
  expect(new Set(cards.map(card => card.uid)).size).toBe(2)
  expect(cards.map(({ name, emails }) => ({ name, emails }))).toEqual(expect.arrayContaining([
    { name: 'Leonie Muster', emails: [sender] },
    { name: 'Erik Beispiel', emails: [recipient] },
  ]))
})
