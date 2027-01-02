import { expect, test } from '@playwright/test'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { requireDeviceStack, runDevice } from './android-device'
import { IMAP_PORT, Mailbox, mbox } from './fixtures'
import { appendRaw, rawMessage } from './helpers-reading'
import { copyWindows, seedCopyMail, sourceCopyMail } from './helpers-mail-copy'

async function exercise(phase: 'windows' | 'controls' | 'reading' | 'flags') {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const mailbox = new Mailbox('copies-' + run + '@example.test')
  const archive = mbox('Archive')
  let totals: Record<string, number[]> = {}
  if (phase === 'windows') {
    totals = await seedCopyMail(mailbox)
  } else {
    await mailbox.createFolder('Archive')
    if (phase === 'flags') {
      await mailbox.seed('INBOX', [{ subject: 'Offline status', text: 'Status saved for the next disconnection' }])
    } else if (phase === 'controls') {
      await mailbox.seed('INBOX', Array.from({ length: 32 }, (_, i) => ({
        subject: 'Past mail ' + (i + 1), text: 'Stored ' + (i + 1), date: new Date('2020-04-04T12:00:00Z')
      })))
    } else {
      const fixture = readFileSync('android/app/src/androidTest/assets/offline-mail.eml', 'utf8')
      const body = ('x'.repeat(980) + '\r\n').repeat(2150)
      const oversized = rawMessage({ self: mailbox.email, subject: 'Oversized mail', body })
      expect(oversized.length).toBeGreaterThan(2 * 1024 * 1024)
      await appendRaw(mailbox, 'INBOX', [Buffer.from(fixture.replace(/\r?\n/g, '\r\n')), oversized])
    }
  }
  async function snapshot() {
    return (await sourceCopyMail(mailbox)).map(({ source, ...entry }) => {
      if (!source) throw Error('Missing source')
      return { ...entry, digest: createHash('sha256').update(source).digest('hex') }
    })
  }
  const before = await snapshot()
  expect(before).toHaveLength(phase === 'windows' ? 5 : phase === 'controls' ? 32 : phase === 'flags' ? 1 : 2)
  let offline: typeof before | undefined
  expect(before.every(row => row.flags.length === 0)).toBe(true)
  const data = Buffer.from(JSON.stringify({ windows: copyWindows, totals })).toString('base64url')
  const output = await runDevice({
    name: 'CopiesDeviceTest', port: 'tcp:19981', provider: IMAP_PORT, certificate: 'copiesCert',
    disconnectMailOn: phase === 'controls' ? undefined : 'Disconnect copies IMAP ' + run,
    reconnect: phase === 'flags' ? {
      connectOn: 'Reconnect copies IMAP ' + run,
      disconnectOn: 'Disconnect copies again ' + run,
      inspect: async signal => {
        const observed = await snapshot()
        signal.throwIfAborted()
        offline = observed
      }
    } : undefined,
    args: ['-e', 'copiesRun', run, '-e', 'copiesPin', pin, '-e', 'copiesPhase', phase,
      '-e', 'copiesArchive', archive, '-e', 'copiesWindows', data]
  })
  if (phase === 'windows') {
    for (const i of copyWindows.keys()) {
      const days = Object.keys(totals).filter(day => output.includes('Window ' + i + ' day ' + day + ' ' + run))
      expect(days).toHaveLength(1)
      expect(output).toContain('Verified window ' + i + ' count ' + totals[days[0]][i] + ' ' + run)
    }
  }
  if (phase === 'controls') expect(output).toContain('Interrupted mail copy on lock ' + run)
  expect(output).toContain('Verified mail copy ' + phase + ' ' + run)
  if (phase === 'flags') {
    expect(offline).toEqual(before)
    expect(await snapshot()).toEqual(before.map(row => ({ ...row, flags: ['\\Flagged', '\\Seen'] })))
  } else {
    expect(await snapshot()).toEqual(before)
  }
}

test('Android replaces three offline mail windows, excludes Archive and reads the saved folder after IMAP disconnects', async () => {
  await exercise('windows')
})

test('Android pauses and cancels an offline download, locks, resumes a new one and reviews a damaged copy', async () => {
  await exercise('controls')
})

test('Android keeps the saved MIME message, headers and attachment after failure and never marks a missing body read', async () => {
  await exercise('reading')
})

test('Android reads and stars saved mail offline, syncs both flags over IMAP and keeps them after a second disconnect', async () => {
  await exercise('flags')
})
