import { listAttachments, parseMessageSource } from '../attachments.js'
import { splitSignedPart } from '../pgp.js'
import { normalAddress } from './address.js'
import { SmimeError } from './errors.js'
import { runJob } from './jobs.js'
import { authorities, certificateChange, keepUnlocked, rememberPerson, revocations, withKeys } from './store.js'

const MAX_LAYERS = 5
const OPAQUE = /^application\/(?:x-)?pkcs7-mime$/i
const DETACHED = /^application\/(?:x-)?pkcs7-signature$/i

export function findSmimePayload(parsed, source) {
  const type = parsed?.headers?.get?.('content-type')
  const parts = parsed?.attachments || []
  if (!type || !source) return null
  if (type.value === 'multipart/signed' && DETACHED.test(String(type.params?.protocol))) {
    const at = parts.findLastIndex((a) => DETACHED.test(a.contentType || ''))
    const split = splitSignedPart(source, type.params.boundary)
    return at === -1 || !split ? null : { smime: true, signed: { ...split, signature: parts[at].content }, hide: [at] }
  }
  const named = type.value === 'application/octet-stream' && /\.p7m$/i.test(parts[0]?.filename || '')
  if ((OPAQUE.test(type.value) || named) && parts.length === 1 && parts[0].content?.length) {
    return { smime: true, cms: parts[0].content, hide: [0] }
  }
  return null
}

export function senderOfMessage(parsed, shown) {
  const lines = (parsed.headerLines || []).filter((h) => h.key === 'from')
  const senders = parsed.from?.value || []
  const address = normalAddress(senders[0]?.address)
  if (lines.length !== 1 || senders.length !== 1 || !address) return null
  return address === normalAddress(shown) ? address : null
}

function statusView({ verified, reason, signer, authority, revocationExpires }) {
  const named = signer ? { signerAddresses: signer.addresses, subject: signer.subject, issuer: signer.issuer, notAfter: signer.notAfter } : { signerAddresses: [] }
  const revocationChecked = verified === true || reason === 'revoked'
  return {
    signed: true, verified, ...(reason ? { reason } : {}), ...named, ...(authority ? { authority } : {}),
    revocationChecked, notChecked: revocationChecked ? [] : ['revocation'], ...(revocationExpires ? { revocationExpires } : {})
  }
}

function outsideOf(parts) {
  const text = parts.map((p) => String(p.text || '').trim()).filter(Boolean).join('\n')
  const html = parts.some((p) => !!p.html)
  return text || html ? { outside: { text, html } } : {}
}

async function openLayer(layer, acct, context) {
  if (layer.signed) {
    const { data, rest, signature } = layer.signed
    const status = await runJob('verifyDetached', { data, signature, ...context }).catch(() => ({ verified: null, reason: 'not_checked' }))
    return { type: 'signed', content: data, rest, status }
  }
  const out = await runJob('openCms', { cms: layer.cms, own: withKeys(acct), ...context })
  if (out.openedWith) keepUnlocked(acct, out.openedWith)
  return { ...out, content: Buffer.from(out.content) }
}

export async function readSmime(payload, acct, from = null) {
  const context = { authorities: authorities(), revocations: revocations(), from, now: Date.now() }
  const outside = []
  let layer = payload
  let status = null
  let encrypted = false
  let message = null
  try {
    for (let depth = 0; layer; depth++) {
      if (depth >= MAX_LAYERS) throw new SmimeError('smime_unsupported')
      const opened = await openLayer(layer, acct, context)
      if (opened.type === 'enveloped') {
        encrypted = true
        if (status) status = { verified: null, reason: 'outside_encryption' }
      } else {
        status = opened.status
      }
      if (opened.rest) outside.push(await parseMessageSource(opened.rest).catch(() => ({})))
      message = await parseMessageSource(opened.content)
      layer = findSmimePayload(message, opened.content)
    }
  } catch (err) {
    const code = err instanceof SmimeError ? err.code : 'smime_unreadable'
    return { kind: 'smime', encrypted: true, decrypted: false, error: code }
  }
  const known = from && status?.verified === true ? learn(status) : null
  const attachments = message.attachments || []
  return {
    kind: 'smime', encrypted, ...(encrypted ? { decrypted: true } : {}),
    ...(status ? statusView(status) : { signed: false }), ...(known ? { certificateChanged: known } : {}),
    text: message.text || '', html: message.html || '',
    attachments: listAttachments(attachments), parts: attachments.map((a) => a.content),
    ...outsideOf(outside)
  }
}

function learn(status) {
  try {
    rememberPerson(status.address, status)
    return certificateChange(status.address, status.signer.fingerprint)
  } catch (err) {
    console.error('[smime] a certificate could not be stored:', err && err.code)
    return null
  }
}
