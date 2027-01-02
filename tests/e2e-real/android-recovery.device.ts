import { test as base, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import resend from '../../docs/contracts/manual-resend.json' with { type: 'json' }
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

async function verifyDelivery(data: ReturnType<typeof fixtures>, repeated = false) {
  const { writer, recipient, cc, bcc, lost } = data
  const boxes = [recipient, cc, bcc]
  const envelopes = smtpLog().filter(e => e.from === writer.email)
  const count = repeated ? resend.afterExplicitResend : resend.beforeDecision
  expect(envelopes).toHaveLength(1 + count)
  expect([...envelopes[0].to].sort()).toEqual(boxes.map(box => box.email).sort())
  for (const envelope of envelopes.slice(1)) expect(envelope.to).toEqual([lost.email])

  async function checkMail(source: string, interrupted = false, saved = false) {
    const mail = await simpleParser(source)
    expect(addrs(mail.from)).toEqual([writer.email])
    expect(addrs(mail.to)).toEqual([interrupted ? lost.email : recipient.email])
    expect(addrs(mail.cc)).toEqual(interrupted ? [] : [cc.email])
    expect(addrs(mail.bcc)).toEqual(saved && !interrupted ? [bcc.email] : [])
    expect(mail.headers.has('bcc')).toBe(saved && !interrupted)
    if (!saved || interrupted) expect(source).not.toContain(bcc.email)
    expect(mail.subject).toBe(interrupted ? data.lostSubject : data.subject)
    expect(mail.text?.trim()).toBe(interrupted ? data.lostBody : data.body)
    expect(mail.messageId).toBeTruthy()
    return mail.messageId
  }

  const deliveredId = await checkMail(envelopes[0].raw)
  const lostId = await checkMail(envelopes[1].raw, true)
  expect(deliveredId).not.toBe(lostId)
  if (repeated) {
    expect(await checkMail(envelopes[2].raw, true)).toBe(lostId)
    expect(resend.sameMessageId).toBe(true)
  }
  const receipts = []
  for (const box of [...boxes, lost]) {
    const messages = await box.messages('INBOX')
    expect(messages).toHaveLength(box === lost ? count : 1)
    if (box === lost && repeated) {
      expect(messages[1].uid).toBeGreaterThan(messages[0].uid)
      expect(await checkMail(messages[1].source ?? '', true)).toBe(lostId)
    }
    const id = await checkMail(messages[0].source ?? '', box === lost)
    expect(id).toBe(box === lost ? lostId : deliveredId)
    receipts.push({ id, uid: messages[0].uid })
  }
  const sent = await writer.messages('Sent')
  expect(sent).toHaveLength(repeated ? 2 : 1)
  if (repeated) {
    expect(sent[1].flags).toContain('\\Seen')
    expect(sent[1].uid).toBeGreaterThan(sent[0].uid)
    expect(await checkMail(sent[1].source ?? '', true, true)).toBe(lostId)
  }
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

async function launch(run: string, pin: string, phase: 'submit' | 'resume' | 'resend') {
  const markerText = 'Recovery unlocked ' + run
  let transcript = ''
  const checkpoints: ReturnType<typeof smtpLog>[] = []
  let prematureSubmission = false
  const observe = phase === 'resend' ? {
    watch: (app: import('node:net').Socket, server: import('node:net').Socket) => {
      let tail = ''
      app.on('data', (chunk: Buffer) => {
        if (checkpoints.length || server.remotePort !== SMTP_PORT) return
        const part = tail + chunk.toString('ascii').toUpperCase()
        if (part.includes('MAIL FROM:')) prematureSubmission = true
        tail = part.slice(-10)
      })
    },
    output: (chunk: Buffer) => {
      transcript += chunk.toString('utf8')
      if (checkpoints.length === 0 && transcript.includes(markerText)) {
        checkpoints.push(smtpLog().filter(e => e.from === fixtures(run).writer.email))
      }
    }
  } : undefined
  const output = await runDevice({
    observe, name: 'RecoveryDeliveryTest', provider: IMAP_PORT, port: 'tcp:19996', certificate: 'recoveryCert',
    smtp: { provider: SMTP_PORT, port: 'tcp:19467' },
    args: ['-e', 'recoveryRun', run, '-e', 'recoveryPin', pin, '-e', 'recoveryPhase', phase]
  })
  const marker = new RegExp('^Recovery ' + phase + ' passed ' + run + ' pid=([1-9][0-9]*)$', 'gm')
  const matches = [...output.replaceAll('\r', '').matchAll(marker)]
  expect(matches).toHaveLength(1)
  if (phase === 'resend') {
    expect(output.split(markerText)).toHaveLength(2)
    expect(checkpoints).toHaveLength(1)
    expect(prematureSubmission).toBe(false)
    const submitted = checkpoints[0].filter(e => e.to.includes(fixtures(run).lost.email))
    expect(submitted).toHaveLength(resend.beforeDecision)
    expect(checkpoints[0]).toHaveLength(1 + resend.beforeDecision)
  }
  return matches[0][1]
}


test('Android delivers To, Cc and Bcc once and keeps a lost SMTP confirmation blocked after restart', async ({ recoveryRun: run }) => {
  test.setTimeout(deviceTimeout(1_680_000))
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  const data = fixtures(run)
  const first = await launch(run, pin, 'submit')
  const before = await verifyDelivery(data)
  await stopTestApp()
  const second = await launch(run, pin, 'resume')
  expect(second).not.toBe(first)
  expect(await verifyDelivery(data)).toEqual(before)
})

test('Android unlocks an unconfirmed draft after restart and resends only on a separate Send with the same Message-ID', async ({ recoveryRun: run }) => {
  test.setTimeout(deviceTimeout(1_680_000))
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  const data = fixtures(run)
  const first = await launch(run, pin, 'submit')
  const before = await verifyDelivery(data)
  await stopTestApp()
  const second = await launch(run, pin, 'resend')
  expect(second).not.toBe(first)
  expect(await verifyDelivery(data, true)).toEqual(before)
})
