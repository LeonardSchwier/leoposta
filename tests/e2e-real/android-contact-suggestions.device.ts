import { expect, test } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { simpleParser } from 'mailparser'
import examples from '../../docs/contracts/contact-suggestions.json' with { type: 'json' }
import { deviceTimeout, requireDeviceStack, runDevice } from './android-device'
import { Dav } from './dav'
import { DAV_PORT, IMAP_PORT, Mailbox, SMTP_PORT, smtpLog } from './fixtures'
import { addrs } from './helpers-sending'

test('Android chooses the second contact address by name, preserves earlier recipients and delivers To, Cc and Bcc once from the active book', async () => {
  test.setTimeout(deviceTimeout(20 * 60_000))
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const user = 'suggest-' + run
  const writer = new Mailbox(user + '@example.test')
  const scope = (email: string) => email.replace('@', '-' + run + '@')
  const contract = {
    ...examples,
    first: scope(examples.first),
    contact: { ...examples.contact, addresses: examples.contact.addresses.map(scope) },
    copy: { ...examples.copy, address: scope(examples.copy.address) },
    blind: { ...examples.blind, address: scope(examples.blind.address) },
    literal: { address: scope(examples.literal.address), similar: scope(examples.literal.similar) },
    crowd: { ...examples.crowd, addresses: examples.crowd.addresses.map(scope) },
    unselected: scope(examples.unselected)
  }
  const { first, contact, copy, blind, literal, crowd, unselected } = contract
  const dav = new Dav(user)
  const active = await dav.mkaddressbook('contacts', 'Contacts')
  const other = await dav.mkaddressbook('other', 'Other')
  async function card(book: string, key: string, name: string, addresses: string[]) {
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:' + key + '-' + run, 'FN:' + name,
      ...addresses.map(address => 'EMAIL:' + address), 'END:VCARD', '']
    await dav.put(book + key + '.vcf', lines.join('\r\n'), 'text/vcard')
  }
  await card(active, 'both', contact.name, contact.addresses)
  await card(active, 'copy', copy.name, [copy.address])
  await card(active, 'blind', blind.name, [blind.address])
  await card(active, 'similar', 'Longer mailbox', [literal.similar])
  await card(active, 'crowd', crowd.name, crowd.addresses)
  await card(other, 'elsewhere', contact.name, [unselected])
  const books = async () => [await dav.list(active), await dav.list(other)]
  const before = await books()
  expect(Object.keys(before[0])).toHaveLength(5)
  expect(Object.keys(before[1])).toHaveLength(1)
  const deliveries = () => smtpLog().filter(entry => entry.from === writer.email)
  expect(deliveries()).toHaveLength(0)
  const data = Buffer.from(JSON.stringify(contract)).toString('base64url')
  const checkpoint = 'Verified explicit choices ' + run
  let transcript = ''
  let submissionsBeforeClick: number | undefined
  let premature = false
  const output = await runDevice({
    observe: {
      output: (chunk: Buffer) => {
        transcript += chunk.toString('utf8')
        if (submissionsBeforeClick === undefined && transcript.includes(checkpoint)) {
          submissionsBeforeClick = deliveries().length
        }
      },
      watch: (app, server) => {
        let tail = ''
        app.on('data', (chunk: Buffer) => {
          if (submissionsBeforeClick !== undefined || server.remotePort !== SMTP_PORT) return
          const text = tail + chunk.toString('ascii').toUpperCase()
          if (text.includes('MAIL FROM:')) premature = true
          tail = text.slice(-10)
        })
      },
    },
    name: 'ContactSuggestionsDeviceTest', provider: IMAP_PORT, port: 'tcp:19975', certificate: 'suggestCert',
    dav: { provider: DAV_PORT, port: 'tcp:19974' }, smtp: { provider: SMTP_PORT, port: 'tcp:19465' },
    args: ['-e', 'suggestRun', run, '-e', 'suggestPin', pin, '-e', 'suggestData', data]
  })
  expect(output.split(checkpoint)).toHaveLength(2)
  expect(submissionsBeforeClick).toBe(0)
  expect(premature).toBe(false)
  expect(output).toContain('Verified contact suggestions ' + run)
  const to = [first, contact.addresses[1]]
  const recipients = [...to, copy.address, blind.address]
  const envelopes = deliveries()
  expect(envelopes).toHaveLength(1)
  expect([...envelopes[0].to].sort()).toEqual([...recipients].sort())
  async function verify(source: string, saved = false) {
    const mail = await simpleParser(source)
    expect(addrs(mail.from)).toEqual([writer.email])
    expect(addrs(mail.to)).toEqual(to)
    expect(addrs(mail.cc)).toEqual([copy.address])
    expect(addrs(mail.bcc)).toEqual(saved ? [blind.address] : [])
    expect(mail.headers.has('bcc')).toBe(saved)
    if (!saved) expect(source).not.toContain(blind.address)
    expect(mail.subject).toBe('Recipient choices ' + run)
    expect(mail.text?.trim()).toBe('One explicit delivery ' + run)
    expect(mail.messageId).toBeTruthy()
    return mail.messageId
  }
  const id = await verify(envelopes[0].raw)
  for (const address of recipients) {
    const inbox = await new Mailbox(address).messages('INBOX')
    expect(inbox).toHaveLength(1)
    expect(await verify(inbox[0].source ?? '')).toBe(id)
  }
  const sent = await writer.messages('Sent')
  expect(sent).toHaveLength(1)
  expect(sent[0].flags).toContain('\\Seen')
  expect(await verify(sent[0].source ?? '', true)).toBe(id)
  for (const address of [contact.addresses[0], unselected, literal.address, literal.similar, ...crowd.addresses]) {
    expect(await new Mailbox(address).messages('INBOX')).toHaveLength(0)
  }
  expect(deliveries()).toHaveLength(1)
  expect(await books()).toEqual(before)
})
