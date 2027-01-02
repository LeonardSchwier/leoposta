import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { observeIdleDelivery } from '../../scripts/android-idle.js'
import { Mailbox, IMAP_PORT, mbox } from './fixtures'
import { requireDeviceStack, runDevice, verifyBlockedNotifications } from './android-device'

test('Android keeps monitoring off when the system has blocked notifications', async () => {
  requireDeviceStack()
  await verifyBlockedNotifications(randomBytes(8).toString('hex'), process.env.LEOPOSTA_TEST_PIN ?? '')
})

test('Android opens the chosen folder of another account from a private IDLE notification without reading the mail', async () => {
  await chosenFolder(false)
})

test('Android restores background IMAP IDLE on a new connection before notifying for the chosen folder', async () => {
  await chosenFolder(true)
})

async function chosenFolder(reconnect: boolean) {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const first = new Mailbox(`first-${run}@example.test`)
  const second = new Mailbox(`second-${run}@example.test`)
  const initial = 'First ' + run
  const existing = 'Existing ' + run
  const outside = 'Outside ' + run
  const arrival = 'Arrival ' + run

  await first.seed('INBOX', [{ subject: initial, text: initial }])
  await second.createFolder('Work')
  await second.seed('Work', [{ subject: existing, text: existing }])
  const inbox = await first.messages('INBOX')
  const work = await second.messages('Work')
  expect(inbox).toMatchObject([{ subject: initial }])
  expect(work).toMatchObject([{ subject: existing }])
  expect(inbox[0].flags).not.toContain('\\Seen')
  expect(work[0].flags).not.toContain('\\Seen')
  expect(await second.messages('INBOX')).toHaveLength(0)

  const proof = observeIdleDelivery(run, async () => {
    await second.seed('INBOX', [{ subject: outside, text: outside }])
    await second.seed('Work', [{ subject: arrival, text: arrival }])
  }, { reconnect })
  const output = await runDevice({
    name: 'AlertLaunchTest', provider: IMAP_PORT, port: 'tcp:19998', certificate: 'alertCert',
    args: ['-e', 'alertRun', run, '-e', 'alertPin', pin, '-e', 'alertFolder', mbox('Work')],
    observe: proof
  })
  await proof.verify()
  expect(output).toContain('Private IDLE alert received ' + run)
  expect(output).toContain('Alert destination verified ' + run)
  expect(output).toContain('Cancelled alert stayed on first account ' + run)
  expect(output).toContain('Alert monitoring disabled ' + run)

  const firstInbox = await first.messages('INBOX')
  const secondInbox = await second.messages('INBOX')
  const selected = await second.messages('Work')
  expect(firstInbox).toMatchObject([{ uid: inbox[0].uid, subject: initial }])
  expect(secondInbox).toMatchObject([{ subject: outside }])
  expect(secondInbox[0].uid).toBeGreaterThan(0)
  expect(selected).toMatchObject([{ uid: work[0].uid, subject: existing }, { subject: arrival }])
  expect(selected[1].uid).toBeGreaterThan(selected[0].uid)
  for (const message of [...firstInbox, ...secondInbox, ...selected]) {
    expect(message.flags).not.toContain('\\Seen')
    expect(message.flags).not.toContain('\\Flagged')
  }
}
