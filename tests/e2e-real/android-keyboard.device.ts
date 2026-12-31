import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { simpleParser } from 'mailparser'
import { requireDeviceStack, runDevice } from './android-device'
import { IMAP_PORT, Mailbox, SMTP_PORT, smtpLog } from './fixtures'
import { addrs } from './helpers-sending'

function setup() {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const account = new Mailbox(`keys-${run}@example.test`)
  const target = new Mailbox(`keytarget-${run}@example.test`)
  const launch = (phase: 'browse' | 'compose') => runDevice({
    name: 'KeyboardMailTest', provider: IMAP_PORT, port: 'tcp:19988', certificate: 'keyCert',
    smtp: { provider: SMTP_PORT, port: 'tcp:19468' },
    args: ['-e', 'keyRun', run, '-e', 'keyPin', pin, '-e', 'keyPhase', phase],
  })
  const outgoing = () => smtpLog().filter(envelope => envelope.from === account.email)
  return { run, account, target, launch, outgoing }
}

async function checkFolder(box: Mailbox, folder: string, expected: Record<string, string[]>) {
  const messages = await box.messages(folder)
  expect(messages).toHaveLength(Object.keys(expected).length)
  const flags = messages.map(message => [
    message.subject, message.flags.filter(flag => flag !== '\\Recent').sort(),
  ])
  expect(Object.fromEntries(flags)).toEqual(expected)
}

test('Android keyboard navigation reads, stars, archives, deletes and moves only the intended messages', async () => {
  const { run, account, target, launch, outgoing } = setup()
  const subjects = ['Thread', 'Mark', 'File', 'Delete', 'Move', 'Leave']
  const now = Date.now()
  await account.seed('INBOX', subjects.map((subject, index) => ({
    from: target.email, to: subject === 'Leave' ? 'route-only@example.test' : account.email,
    cc: subject === 'Mark' ? 'route-only@example.test' : undefined,
    subject, text: 'Body ' + subject, date: new Date(now - index * 60_000),
  })).reverse())
  await account.createFolder('Private')
  await account.seed('Private', [{
    from: target.email, to: account.email, subject: 'Protected',
    text: '-----BEGIN S/MIME authEnveloped-data-----\r\nFixture\r\n-----END S/MIME-----',
  }])
  await checkFolder(account, 'Private', { Protected: [] })
  await account.createFolder('Filed')
  await account.seed('Filed', [{ from: target.email, to: account.email, subject: 'Palette destination', text: 'Body Palette destination' }])
  await checkFolder(account, 'INBOX', Object.fromEntries(subjects.map(subject => [subject, []])))
  await checkFolder(account, 'Filed', { 'Palette destination': [] })
  await checkFolder(account, 'Archive', {})
  await checkFolder(account, 'Trash', {})

  const output = await launch('browse')
  expect(output).toContain('Recipient and rejected searches confirmed ' + run)
  expect(output).toContain('Navigation and flags confirmed ' + run)
  expect(output).toContain('Folder keys confirmed ' + run)
  expect(output).toContain('Private typing confirmed ' + run)
  await checkFolder(account, 'Private', { Protected: ['\\Seen'] })
  await checkFolder(account, 'INBOX', { Thread: ['\\Seen'], Mark: ['\\Flagged'], Leave: [] })
  await checkFolder(account, 'Archive', { File: ['\\Seen'] })
  await checkFolder(account, 'Trash', { Delete: ['\\Seen'] })
  await checkFolder(account, 'Filed', { Move: ['\\Seen'], 'Palette destination': [] })
  expect(outgoing()).toHaveLength(0)
})

test('Android keyboard typing and Ctrl+Enter deliver a new message and a threaded reply exactly once', async () => {
  const { run, account, target, launch, outgoing } = setup()
  const root = `<root-${run}@example.test>`
  const thread = `<thread-${run}@example.test>`
  await account.seed('INBOX', [{
    from: target.email, to: account.email, subject: 'Thread', text: 'Body Thread',
    messageId: thread, references: root,
  }])
  await checkFolder(account, 'INBOX', { Thread: [] })
  await checkFolder(target, 'INBOX', {})
  await checkFolder(account, 'Sent', {})
  const output = await launch('compose')
  expect(output).toContain('Typing and send confirmed ' + run)
  expect(output).toContain('Thread reply confirmed ' + run)
  await checkFolder(account, 'INBOX', { Thread: ['\\Seen'] })

  const envelopes = outgoing()
  expect(envelopes).toHaveLength(2)
  for (const envelope of envelopes) expect(envelope.to).toEqual([target.email])
  async function checkCopies(sources: string[]) {
    const messages = await Promise.all(sources.map(source => simpleParser(source)))
    expect(messages.map(message => message.subject).sort()).toEqual(['Keyboard note', 'Re: Thread'])
    for (const message of messages) {
      expect(addrs(message.from)).toEqual([account.email])
      expect(addrs(message.to)).toEqual([target.email])
      expect(message.headers.has('cc')).toBe(false)
      expect(message.headers.has('bcc')).toBe(false)
      expect(message.messageId).toBeTruthy()
    }
    const note = messages.find(message => message.subject === 'Keyboard note')!
    expect(note.text?.trim()).toBe('asduvnjk?')
    expect(note.inReplyTo).toBeUndefined()
    expect(note.references).toBeUndefined()
    const reply = messages.find(message => message.subject === 'Re: Thread')!
    expect(reply.text?.trimStart()).toMatch(/^Reply by keyboard\r?\n/)
    expect(reply.text).toContain('> Body Thread')
    expect(reply.inReplyTo).toBe(thread)
    expect(reply.references).toEqual([root, thread])
    expect(note.messageId).not.toBe(reply.messageId)
    return [note.messageId, reply.messageId]
  }
  const ids = await checkCopies(envelopes.map(envelope => envelope.raw))
  const receipts = await target.messages('INBOX')
  const sent = await account.messages('Sent')
  for (const message of sent) expect(message.flags).toContain('\\Seen')
  for (const copies of [receipts, sent]) {
    expect(await checkCopies(copies.map(copy => copy.source ?? ''))).toEqual(ids)
  }
})
