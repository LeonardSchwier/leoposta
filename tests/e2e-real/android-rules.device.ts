import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { Mailbox, IMAP_PORT, mbox } from './fixtures'
import { requireDeviceStack, runDevice } from './android-device'
import contract from '../../docs/contracts/inbox-rules.json' with { type: 'json' }

test('Android applies the first matching inbox rule to new mail only and respects a disabled refresh', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const mailbox = new Mailbox(`rules-${run}@example.test`)
  const { rules, before, disabled, arrivals } = contract
  const destination = rules.find(rule => rule.action.type === 'move')!.action.value!
  const keyword = rules.find(rule => rule.action.type === 'label')!.action.value!
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(destination) || destination.toUpperCase() === 'INBOX') {
    throw new Error('Expected a safe destination folder name')
  }
  const target = mbox(destination)
  if (!/^(?:INBOX\.)?[A-Za-z0-9_-]{1,64}$/.test(target)) throw new Error('Invalid IMAP target')
  await mailbox.createFolder(destination)
  const status = await mailbox.with(client => client.status(target, { uidNext: true }))
  if (!status || !status.uidNext) throw new Error('Missing destination UID')
  const raw = [
    `From: "${before.from}" <${before.fromAddress}>`,
    'To: ' + before.to.join(', '),
    'Subject: ' + before.subject,
    `Message-ID: <baseline-${run}@example.test>`,
    'Date: ' + new Date().toUTCString(),
    '', 'Body',
  ].join('\r\n')
  const appended = await mailbox.with(client => client.append('INBOX', raw))
  if (!appended || !appended.uid) throw new Error('Missing baseline UID')
  const snapshot = async (folder: string) => (await mailbox.messages(folder)).map(({ uid, subject, flags }) => ({
    uid, subject, flags: flags.filter(flag => flag !== '\\Recent').sort(),
  }))
  expect(await snapshot('INBOX')).toEqual([{ uid: appended.uid, subject: before.subject, flags: [] }])
  expect(await snapshot(destination)).toEqual([])

  const all = [before, disabled, ...arrivals]
  const moved = arrivals.filter(message => message.expected === 'move')
  expect(moved).toHaveLength(1)
  const filed = [{ uid: status.uidNext, subject: moved[0].subject, flags: [] }]
  const pending = all.filter(message => message.expected !== 'move')
  const expected = pending.map(message => ({
    subject: message.subject,
    flags: message.expected === 'label' ? [keyword] : message.expected === 'star' ? ['\\Flagged'] : [],
  }))
  const verifyAndClear = async () => {
    const inbox = await snapshot('INBOX')
    expect(inbox.map(({ subject, flags }) => ({ subject, flags }))).toEqual(expected)
    expect(inbox[0].uid).toBe(appended.uid)
    for (let i = 1; i < inbox.length; i++) expect(inbox[i].uid).toBeGreaterThan(inbox[i - 1].uid)
    expect(await snapshot(destination)).toEqual(filed)
    const changed = inbox.filter(message => message.flags.length > 0)
    expect(changed).toHaveLength(2)
    await mailbox.with(async client => {
      await client.mailboxOpen('INBOX')
      for (const { uid, flags } of changed) {
        expect(await client.messageFlagsRemove(uid, flags, { uid: true })).toBe(true)
      }
    })
    return inbox.map(({ uid, subject }) => ({ uid, subject, flags: [] }))
  }

  const first = 'First match confirmed ' + run
  let stream = ''
  const capture = () => verifyAndClear().then(cleared => ({ cleared }), (error: unknown) => ({ error }))
  let proof: ReturnType<typeof capture> | undefined
  let output: string
  try {
    output = await runDevice({
      name: 'InboxRulesTest', provider: IMAP_PORT, port: 'tcp:19987', certificate: 'ruleCert',
      args: ['-e', 'ruleRun', run, '-e', 'rulePin', pin,
        '-e', 'ruleData', Buffer.from(JSON.stringify(contract)).toString('base64url'), '-e', 'ruleTarget', target],
      observe: {
        watch() {},
        output(chunk) {
          if (proof) return
          stream += chunk.toString('utf8')
          if (stream.includes(first)) proof = capture()
        },
      },
    })
  } catch (deviceError) {
    const result = await proof
    if (result && 'error' in result) throw new AggregateError([result.error, deviceError], 'Rule check and instrumentation failed')
    throw deviceError
  }
  if (!proof) throw new Error('Did not observe the first match during instrumentation')
  const result = await proof
  if ('error' in result) throw result.error
  for (const marker of ['Disabled cursor confirmed ', 'First match confirmed ', 'No replay confirmed ']) {
    expect(output).toContain(marker + run)
  }
  expect(await snapshot('INBOX')).toEqual(result.cleared)
  expect(await snapshot(destination)).toEqual(filed)
})
