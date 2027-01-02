import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { observeIdleDelivery } from '../../scripts/android-idle.js'
import { Mailbox, IMAP_PORT } from './fixtures'
import { requireDeviceStack, runDevice } from './android-device'

test('Android 10 unlocks once, reads the selected message and notifies in the background via IMAP IDLE', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const box = new Mailbox(`unlock-${run}@example.test`)
  const next = 'Background ' + run
  const proof = observeIdleDelivery(run, () => box.seed('INBOX', [{ subject: next, text: 'Private ' + run }]))

  await box.seed('INBOX', [{ subject: 'Device ' + run, text: 'Opened ' + run }])
  const before = await box.messages('INBOX')
  expect(before).toHaveLength(1)
  expect(before[0].flags).not.toContain('\\Seen')

  const output = await runDevice({
    name: 'CredentialLaunchTest', provider: IMAP_PORT, port: 'tcp:19994', certificate: 'unlockCert',
    args: ['-e', 'unlockRun', run, '-e', 'unlockPin', pin], observe: proof
  })
  expect(output).toContain('Credential retry and recreation passed ' + run)
  expect(output).toContain('Color warning stayed private until unlock ' + run)
  await proof.verify()
  expect(output).toContain('Private IDLE notification passed ' + run)
  expect(output).toContain('Foreground status and stop verified ' + run)
  const after = await box.messages('INBOX')
  expect(after).toHaveLength(2)
  expect(after[0].uid).toBe(before[0].uid)
  expect(after[0].flags).toContain('\\Seen')
  expect(after[1].uid).toBeGreaterThan(after[0].uid)
  expect(after[1].subject).toBe(next)
  expect(after[1].flags).not.toContain('\\Seen')
})
