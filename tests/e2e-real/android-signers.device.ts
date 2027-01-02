import { test, expect } from '@playwright/test'
import { createHash, randomBytes } from 'node:crypto'
import * as openpgp from 'openpgp'
import contract from '../../docs/contracts/mail-signatures.json' with { type: 'json' }
import { makeKey } from '../../server/fixtures/pgpMail.js'
import { mail, opaqueBody, root, signCms, textPart, verifyMail } from '../../server/fixtures/smimePki.js'
import { requireDeviceStack, runDevice } from './android-device'
import { IMAP_PORT, Mailbox, smtpLog } from './fixtures'
import { appendRaw, rawMessage } from './helpers-reading'

test('Android identifies the OpenPGP signing key separately from From and keeps an untrusted S/MIME message unverified', async () => {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const mailbox = new Mailbox('signers-' + run + '@example.test')
  const issued = new Date('2024-01-15T12:00:00Z')
  const written = new Date('2024-01-16T12:00:00Z')
  const pair = await makeKey({ type: 'rsa', email: contract.signer, date: issued })
  const signingKeys = await openpgp.readPrivateKey({ armoredKey: pair.privateKey })
  const verificationKeys = await openpgp.readKey({ armoredKey: pair.publicKey })
  expect(verificationKeys.getCreationTime()).toEqual(issued)
  const sources: Buffer[] = []
  for (const [index, author] of contract.authors.entries()) {
    const text = 'Signed text ' + index
    const signed = await openpgp.sign({
      message: await openpgp.createMessage({ binary: Buffer.from(text) }), signingKeys, date: written, format: 'armored'
    })
    const check = await openpgp.verify({ message: await openpgp.readMessage({ armoredMessage: signed }), verificationKeys })
    expect(check.signatures).toHaveLength(1)
    expect(await check.signatures[0].verified).toBe(true)
    const signature = await check.signatures[0].signature
    expect(signature.packets).toHaveLength(1)
    expect(signature.packets[0].created).toEqual(written)
    const attached = index === 0
    const type = attached ? 'multipart/mixed; boundary="mail-example"' : 'text/plain; charset=UTF-8'
    const body = attached ? [
      '--mail-example', 'Content-Type: text/plain; charset=UTF-8', '', signed,
      '--mail-example', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="unsigned-note.txt"',
      '', 'Outside the signed text', '--mail-example--', ''
    ].join('\r\n') : signed
    sources.push(rawMessage({
      self: mailbox.email, from: author.from || null, subject: 'Mailbox case ' + index,
      headers: ['Content-Type: ' + type, 'Sender: ' + contract.signer], body
    }))
  }
  const ca = root('Example Signing Root')
  const sender = ca.issue({ email: contract.signer })
  const plain = textPart('Trust requires this issuer')
  const signed = mail(opaqueBody(signCms(sender, Buffer.from(plain), { attached: true }), 'signed-data'), {
    from: contract.signer, to: mailbox.email, subject: 'External issuer'
  })
  expect(verifyMail(signed, ca).toString()).toContain('Trust requires this issuer')
  sources.push(signed)
  await appendRaw(mailbox, 'INBOX', sources)
  async function snapshot() {
    return (await mailbox.messages('INBOX')).map(({ uid, flags, source }) => {
      if (!source) throw Error('Missing source')
      return { uid, read: flags.includes('\\Seen'), digest: createHash('sha256').update(source).digest('hex') }
    })
  }
  const before = await snapshot()
  expect(before).toHaveLength(4)
  expect(before.every(item => !item.read)).toBe(true)
  const output = await runDevice({
    name: 'SignerDeviceTest', certificate: 'signersCert', provider: IMAP_PORT, port: 'tcp:19978',
    args: ['-e', 'signersRun', run, '-e', 'signersPin', pin,
      '-e', 'signersPublic', Buffer.from(pair.publicKey).toString('base64url'),
      '-e', 'signersFingerprint', verificationKeys.getFingerprint().toUpperCase()]
  })
  expect(output).toContain('Verified signature display ' + run)
  expect(await snapshot()).toEqual(before.map(item => ({ ...item, read: true })))
  expect(smtpLog().filter(row => row.from === mailbox.email)).toHaveLength(0)
})
