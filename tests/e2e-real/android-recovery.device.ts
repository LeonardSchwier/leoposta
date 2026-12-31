import { test as base, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { simpleParser } from 'mailparser'
import { IMAP_PORT, Mailbox, SMTP_PORT, smtpLog } from './fixtures'
import { addrs } from './helpers-sending'
import { cleanupRecovery, deviceTimeout, requireDeviceStack, runDevice, stopTestApp } from './android-device'

function fixtures(run: string) {
  const box = (prefix: string) => new Mailbox(prefix + '-' + run + '@example.test')
  return {
    writer: box('outgoing'), recipient: box('recipient'), cc: box('cc'), bcc: box('bcc'),
    lost: box('dropped-once'), subject: 'Delivered ' + run, body: 'Grüße aus Compose ' + run,
    lostSubject: 'Unconfirmed ' + run, lostBody: 'Single delivery ' + run
  }
}

async function verifyDelivery(data: ReturnType<typeof fixtures>) {
  const { writer, recipient, cc, bcc, lost } = data
  const boxes = [recipient, cc, bcc]
  const envelopes = smtpLog().filter(e => e.from === writer.email)
  expect(envelopes).toHaveLength(2)
  expect([...envelopes[0].to].sort()).toEqual(boxes.map(box => box.email).sort())
  expect(envelopes[1].to).toEqual([lost.email])

  async function checkMail(source: string, interrupted = false, saved = false) {
    const mail = await simpleParser(source)
    expect(addrs(mail.from)).toEqual([writer.email])
    expect(addrs(mail.to)).toEqual([interrupted ? lost.email : recipient.email])
    expect(addrs(mail.cc)).toEqual(interrupted ? [] : [cc.email])
    expect(addrs(mail.bcc)).toEqual(saved ? [bcc.email] : [])
    expect(mail.headers.has('bcc')).toBe(saved)
    if (!saved) expect(source).not.toContain(bcc.email)
    expect(mail.subject).toBe(interrupted ? data.lostSubject : data.subject)
    expect(mail.text?.trim()).toBe(interrupted ? data.lostBody : data.body)
    expect(mail.messageId).toBeTruthy()
    return mail.messageId
  }

  const deliveredId = await checkMail(envelopes[0].raw)
  const lostId = await checkMail(envelopes[1].raw, true)
  expect(deliveredId).not.toBe(lostId)
  const receipts = []
  for (const box of [...boxes, lost]) {
    const messages = await box.messages('INBOX')
    expect(messages).toHaveLength(1)
    const id = await checkMail(messages[0].source ?? '', box === lost)
    expect(id).toBe(box === lost ? lostId : deliveredId)
    receipts.push({ id, uid: messages[0].uid })
  }
  const sent = await writer.messages('Sent')
  expect(sent).toHaveLength(1)
  expect(sent[0].flags).toContain('\\Seen')
  expect(await checkMail(sent[0].source ?? '', false, true)).toBe(deliveredId)
  return { receipts, sentUid: sent[0].uid }
}

const test = base.extend<{ recoveryRun: string }>({
  recoveryRun: [async ({}, use) => {
    requireDeviceStack()
    if (!/^[0-9]{6}$/.test(process.env.LEOPOSTA_TEST_PIN ?? '')) {
      throw new Error('Set the six-digit disposable emulator PIN')
    }
    const run = randomBytes(8).toString('hex')
    try {
      await use(run)
    } finally {
      await cleanupRecovery(run)
    }
  }, { timeout: 300_000 }]
})

test('Android delivers To, Cc and Bcc once and keeps a lost SMTP confirmation blocked after restart', async ({ recoveryRun: run }) => {
  test.setTimeout(deviceTimeout(1_680_000))
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  const data = fixtures(run)
  const launch = async (phase: 'submit' | 'resume') => {
    const output = await runDevice({
      name: 'RecoveryDeliveryTest', provider: IMAP_PORT, port: 'tcp:19996', certificate: 'recoveryCert',
      smtp: { provider: SMTP_PORT, port: 'tcp:19467' },
      args: ['-e', 'recoveryRun', run, '-e', 'recoveryPin', pin, '-e', 'recoveryPhase', phase]
    })
    const marker = new RegExp('^Recovery ' + phase + ' passed ' + run + ' pid=([1-9][0-9]*)$', 'gm')
    const matches = [...output.replaceAll('\r', '').matchAll(marker)]
    expect(matches).toHaveLength(1)
    return matches[0][1]
  }

  const first = await launch('submit')
  const before = await verifyDelivery(data)
  await stopTestApp()
  const second = await launch('resume')
  expect(second).not.toBe(first)
  expect(await verifyDelivery(data)).toEqual(before)
})
