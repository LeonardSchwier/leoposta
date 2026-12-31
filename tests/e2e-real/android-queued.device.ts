import { expect, test } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import contract from '../../docs/contracts/queued-delivery.json' with { type: 'json' }
import { deviceTimeout, requireDeviceStack, runDevice } from './android-device'
import { simpleParser } from 'mailparser'
import { IMAP_PORT, SMTP_PORT, Mailbox, smtpLog } from './fixtures'
import { addrs } from './helpers-sending'

test('Android queues a draft with an attachment while IMAP and SMTP are disconnected and delivers it once after both routes return', async () => {
  test.setTimeout(deviceTimeout(20 * 60_000))
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const data = Buffer.from(JSON.stringify(contract))
  const { body, attachment, submissions } = contract
  expect(contract.id).toBe('offline.queue-mail')
  expect(submissions).toBe(1)
  const account = new Mailbox('queue-' + run + '@example.test')
  const target = new Mailbox('destination-' + run + '@example.test')
  const subject = 'Queued delivery ' + run
  const deliveries = () => smtpLog().filter(entry => entry.from === account.email)
  async function empty(signal?: AbortSignal) {
    expect(deliveries()).toHaveLength(0)
    expect(await target.messages('INBOX')).toHaveLength(0)
    signal?.throwIfAborted()
    expect(await account.messages('Sent')).toHaveLength(0)
    signal?.throwIfAborted()
    expect(deliveries()).toHaveLength(0)
  }
  await empty()
  let inspections = 0
  async function inspect(signal: AbortSignal) {
    expect(++inspections).toBe(1)
    await empty(signal)
  }
  const output = await runDevice({
    name: 'QueuedDeliveryDeviceTest', certificate: 'queueCert', provider: IMAP_PORT, port: 'tcp:19972',
    smtp: { provider: SMTP_PORT, port: 'tcp:19463' },
    disconnectMailOn: 'Disconnect queued mail ' + run,
    reconnect: { connectOn: 'Reconnect queued mail ' + run, inspect },
    args: ['-e', 'queueRun', run, '-e', 'queuePin', pin, '-e', 'queueData', data.toString('base64url')]
  })
  expect(inspections).toBe(1)
  const markers = ['Disconnect queued mail', 'Reconnect queued mail', 'Verified routes before dispatch', 'Verified queued delivery']
  let position = -1
  for (const marker of markers) {
    const signal = marker + ' ' + run
    expect(output.split(signal)).toHaveLength(2)
    expect(output.indexOf(signal)).toBeGreaterThan(position)
    position = output.indexOf(signal)
  }
  async function verify(source: string) {
    const mail = await simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true })
    expect(addrs(mail.from)).toEqual([account.email])
    expect(addrs(mail.to)).toEqual([target.email])
    expect(addrs(mail.cc)).toEqual([])
    expect(addrs(mail.bcc)).toEqual([])
    expect(mail.headers.has('bcc')).toBe(false)
    expect(mail.subject).toBe(subject)
    expect(mail.text?.replaceAll('\r\n', '\n').replace(/\n$/, '')).toBe(body)
    expect(mail.messageId).toMatch(/^<[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}@leoposta\.invalid>$/)
    expect(mail.inReplyTo).toBeUndefined()
    expect(mail.references).toBeUndefined()
    expect(mail.attachments).toHaveLength(1)
    const file = mail.attachments[0]
    expect(file.filename).toBe(attachment.name)
    expect(file.contentDisposition).toBe('attachment')
    expect(file.content).toEqual(Buffer.from(attachment.text, 'utf8'))
    return mail.messageId
  }
  const envelopes = deliveries()
  expect(envelopes).toHaveLength(submissions)
  expect(envelopes[0].to).toEqual([target.email])
  const id = await verify(envelopes[0].raw)
  const inbox = await target.messages('INBOX')
  expect(inbox).toHaveLength(1)
  expect(await verify(inbox[0].source ?? '')).toBe(id)
  const sent = await account.messages('Sent')
  expect(sent).toHaveLength(1)
  expect(sent[0].flags).toContain('\\Seen')
  expect(await verify(sent[0].source ?? '')).toBe(id)
  expect(await account.messages('INBOX')).toHaveLength(0)
  expect(deliveries()).toHaveLength(submissions)
})
