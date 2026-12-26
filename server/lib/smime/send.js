import { addressesOf, assemble, buildEntity, contentOnly, newMessageId, PgpSendError } from '../pgpSend.js'
import { normalAddress } from './address.js'
import { runJob } from './jobs.js'
import { authorities, certificateFor, isCurrent, keyOf, ownCertificates, people } from './store.js'

const OPAQUE_TYPE = 'application/pkcs7-mime; smime-type=enveloped-data; name="smime.p7m"'
const SIGNED_TYPE = 'multipart/signed; micalg=sha-256; protocol="application/pkcs7-signature"'

export async function recipientCertificates(addresses) {
  const wanted = addressesOf(addresses)
  const known = people().filter((p) => p.canEncrypt === true && isCurrent(p))
  const asked = wanted.flatMap((address) => known.filter((p) => p.address === normalAddress(address)).map((p) => ({ ...p, wanted: address })))
  const usable = asked.length
    ? await runJob('checkRecipients', { entries: asked.map(({ address, certificate, chain }) => ({ address, certificate, chain })), authorities: authorities(), now: Date.now() })
    : []
  const byAddress = new Map()
  asked.forEach((p, i) => { if (usable[i] && !byAddress.has(p.wanted)) byAddress.set(p.wanted, p.certificate) })
  return { certificates: byAddress, found: wanted.filter((a) => byAddress.has(a)), missing: wanted.filter((a) => !byAddress.has(a)) }
}

function ownFor(acct, purpose) {
  const found = certificateFor(acct, purpose)
  if (found) return found
  const why = ownCertificates(acct).length ? 'has no valid S/MIME certificate for its address that can' : 'has no S/MIME certificate to'
  throw new PgpSendError('smime_no_own_certificate', purpose === 'canSign'
    ? `${acct.email} ${why} sign. Import one in Settings → S/MIME.`
    : `${acct.email} ${why} encrypt. Import one in Settings → S/MIME: mail is also encrypted to your own certificate so the copy in Sent stays readable.`)
}

async function signedEntity(entity, own, now) {
  const signature = await runJob('signDetached', { data: entity, certificate: own.certificate, chain: own.chain, key: keyOf(own), now })
  return [
    { contentType: 'text/plain', raw: entity },
    {
      contentType: 'application/pkcs7-signature; name="smime.p7s"',
      headers: { 'Content-Description': 'S/MIME digital signature', 'Content-Disposition': 'attachment; filename="smime.p7s"', 'Content-Transfer-Encoding': 'base64' },
      content: Buffer.from(signature)
    }
  ]
}

const encryptedPart = (cms) => ({
  headers: { 'Content-Description': 'S/MIME encrypted message', 'Content-Disposition': 'attachment; filename="smime.p7m"', 'Content-Transfer-Encoding': 'base64' },
  content: cms
})

export async function buildSmimeMail(acct, messageData, { sign, encrypt }, { date = new Date(), messageId } = {}) {
  const { accountId: _ignored, ...mail } = messageData
  void _ignored
  mail.date = date
  mail.messageId = messageId || newMessageId(acct.email)
  const toCc = [...new Set([...addressesOf(mail.to), ...addressesOf(mail.cc)])]
  const bcc = addressesOf(mail.bcc).filter((a) => !toCc.includes(a))

  const signer = sign ? ownFor(acct, 'canSign') : null
  if (signer && !keyOf(signer)) {
    throw new PgpSendError('smime_locked', `Your S/MIME key for ${acct.email} is locked. Enter its passphrase to sign.`, { status: 423 })
  }
  const self = encrypt ? ownFor(acct, 'canEncrypt') : null
  const found = encrypt ? await recipientCertificates([...toCc, ...bcc]) : null
  if (found?.missing.length) {
    throw new PgpSendError('smime_missing_certificates',
      `No valid S/MIME certificate for ${found.missing.join(', ')}. Leoposta learns it when you open a signed mail from them, or send without encryption.`,
      { missing: found.missing })
  }

  const entity = Buffer.from(await buildEntity(mail), 'utf-8')
  const parts = signer ? await signedEntity(entity, signer, date.getTime()) : null
  if (!encrypt) {
    return {
      messageId: mail.messageId,
      sends: [{ envelope: { from: acct.email, to: [...toCc, ...bcc] }, raw: await assemble(mail, SIGNED_TYPE, parts) }],
      sentRaw: await assemble(mail, SIGNED_TYPE, parts, { keepBcc: true })
    }
  }

  const inner = parts ? Buffer.from(contentOnly(await assemble({}, SIGNED_TYPE, parts)), 'utf-8') : entity
  const encryptTo = async (addresses) => encryptedPart(Buffer.from(await runJob('encryptFor', {
    data: inner, certificates: [...new Set([self.certificate, ...addresses.map((a) => found.certificates.get(a))])]
  })))
  const main = await encryptTo(toCc)
  const sends = [{ envelope: { from: acct.email, to: toCc }, raw: await assemble(mail, OPAQUE_TYPE, [], { body: main }) }]
  for (const b of bcc) {
    sends.push({ envelope: { from: acct.email, to: [b] }, raw: await assemble(mail, OPAQUE_TYPE, [], { body: await encryptTo([...toCc, b]) }), bcc: b })
  }
  return { messageId: mail.messageId, sends, sentRaw: await assemble(mail, OPAQUE_TYPE, [], { body: main, keepBcc: true }) }
}
