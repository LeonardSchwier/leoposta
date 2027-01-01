import { expect, test } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import * as openpgp from 'openpgp'
import example from '../../docs/contracts/public-key-import.json' with { type: 'json' }
import { makeKey } from '../../server/fixtures/pgpMail.js'
import { requireDeviceStack, runDevice } from './android-device'
import { IMAP_PORT, Mailbox, smtpLog } from './fixtures'

test('Android preserves a public key after a rejected file in storage and the system document picker', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const box = new Mailbox('public-' + run + '@example.test')
  const subject = 'Initial ' + run
  const submissions = () => smtpLog().filter(entry => entry.from === box.email).length
  expect(example.id).toBe('pgp.import')
  expect(example.afterRejection.fingerprint).toBe('unchanged')
  expect(example.afterRejection.publicKeyCount).toBe(1)
  await box.seed('INBOX', [{ subject, text: 'Keep this message unread.' }])
  const before = await box.messages('INBOX')
  expect(before).toHaveLength(1)
  expect(before[0].subject).toBe(subject)
  expect(before[0].flags).not.toContain('\\Seen')
  expect(before[0].source).toBeTruthy()
  expect(submissions()).toBe(0)
  async function publicFile(date: Date) {
    const { publicKey } = await makeKey({ type: 'rsa', email: example.address, date })
    const key = await openpgp.readKey({ armoredKey: publicKey })
    expect(key.isPrivate()).toBe(false)
    expect(key.getCreationTime().getTime()).toBe(Math.floor(date.getTime() / 1000) * 1000)
    return { file: Buffer.from(publicKey).toString('base64url'), fingerprint: key.getFingerprint().toUpperCase() }
  }
  const good = await publicFile(new Date('2024-01-15T12:00:00Z'))
  const later = await publicFile(new Date(Date.now() + 86_400_000))
  expect(good.fingerprint).not.toBe(later.fingerprint)
  const output = await runDevice({
    name: 'PublicImportDeviceTest', certificate: 'publicImportCert', provider: IMAP_PORT, port: 'tcp:19970',
    args: ['-e', 'publicImportRun', run, '-e', 'publicImportPin', pin,
      '-e', 'publicImportRecipient', Buffer.from(example.address).toString('base64url'),
      '-e', 'publicImportGood', good.file, '-e', 'publicImportFingerprint', good.fingerprint,
      '-e', 'publicImportText', Buffer.from(example.rejectedText).toString('base64url'),
      '-e', 'publicImportLater', later.file]
  })
  for (const label of ['Kept public key in storage', 'Kept public key in editor']) {
    expect(output.split(label + ' ' + run)).toHaveLength(2)
  }
  const after = await box.messages('INBOX')
  expect(after).toEqual(before)
  expect(after[0].flags.includes('\\Seen')).toBe(example.afterRejection.markRead)
  expect(submissions()).toBe(example.afterRejection.sent)
})
