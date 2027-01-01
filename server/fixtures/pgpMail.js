import crypto from 'node:crypto'
import * as openpgp from 'openpgp'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'

export async function makeKey({ type = 'ecc', email = 'me@example.test', passphrase = undefined, date = new Date() } = {}) {
  const opts = type === 'rsa'
    ? { type: 'rsa', rsaBits: 3072 }
    : { type: 'ecc', curve: 'curve25519Legacy' }
  const k = await openpgp.generateKey({ ...opts, userIDs: [{ name: 'Test', email }], passphrase, date, format: 'armored' })
  return { privateKey: k.privateKey, publicKey: k.publicKey, passphrase }
}

async function encryptText(text, recipientPublic, { signWith, signPassphrase } = {}) {
  const encryptionKeys = await openpgp.readKey({ armoredKey: recipientPublic })
  let signingKeys
  if (signWith) {
    const k = await openpgp.readPrivateKey({ armoredKey: signWith })
    signingKeys = k.isDecrypted() ? k : await openpgp.decryptKey({ privateKey: k, passphrase: signPassphrase })
  }
  return openpgp.encrypt({ message: await openpgp.createMessage({ text }), encryptionKeys, signingKeys })
}

async function build(mail) {
  return new MailComposer(mail).compile().build()
}

export async function inlineEncrypted({ from, to, subject, text, publicKey, signWith = undefined, signPassphrase = undefined }) {
  const armored = await encryptText(text, publicKey, { signWith, signPassphrase })
  return build({ from, to, subject, text: armored })
}

export async function pgpMimeEncrypted({ from, to, subject, text, attachments = [], publicKey, signWith = undefined, signPassphrase = undefined }) {
  const inner = (await build({ text, attachments })).toString('utf-8')
  const sep = inner.indexOf('\r\n\r\n')
  const headers = inner.slice(0, sep).split(/\r\n(?![ \t])/).filter(h => /^content-/i.test(h)).join('\r\n')
  const entity = headers + '\r\n\r\n' + inner.slice(sep + 4)
  const armored = await encryptText(entity, publicKey, { signWith, signPassphrase })
  const boundary = '----leoposta-pgp-' + crypto.randomBytes(12).toString('hex')
  const head = await build({ from, to, subject, text: 'x' })
  const h = head.toString('utf-8')
  const outerHeaders = h.slice(0, h.indexOf('\r\n\r\n')).split(/\r\n(?![ \t])/).filter(l => !/^content-/i.test(l))
  return Buffer.from([
    ...outerHeaders,
    `Content-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="${boundary}"`,
    '',
    'This is an OpenPGP/MIME encrypted message (RFC 4880 and 3156)',
    `--${boundary}`,
    'Content-Type: application/pgp-encrypted',
    'Content-Description: PGP/MIME version identification',
    '',
    'Version: 1',
    '',
    `--${boundary}`,
    'Content-Type: application/octet-stream; name="encrypted.asc"',
    'Content-Description: OpenPGP encrypted message',
    'Content-Disposition: inline; filename="encrypted.asc"',
    '',
    armored.replace(/\r?\n/g, '\r\n').trimEnd(),
    '',
    `--${boundary}--`,
    ''
  ].join('\r\n'), 'utf-8')
}

export async function encryptFile(bytes, publicKey, { armor = false, filename = '', signWith } = {}) {
  const encryptionKeys = await openpgp.readKey({ armoredKey: publicKey })
  const message = await openpgp.createMessage({ binary: new Uint8Array(bytes), filename })
  const signingKeys = signWith ? await openpgp.readPrivateKey({ armoredKey: signWith }) : undefined
  const out = await openpgp.encrypt({ message, encryptionKeys, signingKeys, format: armor ? 'armored' : 'binary' })
  return Buffer.from(out)
}

export async function withAttachments({ from, to, subject, text, attachments = [] }) {
  return build({ from, to, subject, text, attachments })
}

export async function encryptedAscWrapper({ from, to, subject, text, attachments = [], publicKey, outerText = '', signWith }) {
  const inner = (await build({ text, attachments })).toString('utf-8')
  const sep = inner.indexOf('\r\n\r\n')
  const headers = inner.slice(0, sep).split(/\r\n(?![ \t])/).filter(h => /^content-/i.test(h)).join('\r\n')
  const armored = await encryptText(headers + '\r\n\r\n' + inner.slice(sep + 4), publicKey, { signWith })
  return build({
    from, to, subject, text: outerText,
    attachments: [{ filename: 'encrypted.asc', content: armored, contentType: 'application/octet-stream' }]
  })
}

export async function signedEntity(entity, privateArmored) {
  const bytes = Buffer.from(entity)
  const signature = await openpgp.sign({
    message: await openpgp.createMessage({ binary: new Uint8Array(bytes) }),
    signingKeys: await openpgp.readPrivateKey({ armoredKey: privateArmored }),
    detached: true
  })
  return { bytes, signature: String(signature) }
}

export function multipartSigned({ from, to, subject }, { bytes, signature }, appended = [], prepended = []) {
  const boundary = 'signed-boundary'
  const signaturePart = ['Content-Type: application/pgp-signature; name="signature.asc"', 'Content-Disposition: attachment; filename="signature.asc"', '', signature.trimEnd().replace(/\r?\n/g, '\r\n')].join('\r\n')
  const parts = [...prepended, bytes, signaturePart, ...appended]
  return Buffer.concat([
    Buffer.from([`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, 'MIME-Version: 1.0', `Content-Type: multipart/signed; micalg=pgp-sha512; protocol="application/pgp-signature"; boundary="${boundary}"`, '', ''].join('\r\n')),
    ...parts.flatMap((p) => [Buffer.from(`--${boundary}\r\n`), Buffer.from(p), Buffer.from('\r\n')]),
    Buffer.from(`--${boundary}--\r\n`)
  ])
}

export async function clearsigned(text, privateArmored) {
  const signed = await openpgp.sign({
    message: await openpgp.createCleartextMessage({ text }),
    signingKeys: await openpgp.readPrivateKey({ armoredKey: privateArmored })
  })
  return String(signed).trimEnd().replace(/\r\n/g, '\n')
}
