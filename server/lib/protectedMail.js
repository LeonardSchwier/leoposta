import { parseMessageSource } from './attachments.js'
import { coveredMessage, findPgpPayload, processPgp } from './pgp.js'
import { findSmimePayload, readSmime } from './smime/read.js'

export const findPayload = (parsed, source) => findSmimePayload(parsed, source) || findPgpPayload(parsed, source)

export const readPayload = (payload, acct, from) => (payload.smime ? readSmime(payload, acct, from) : processPgp(payload, acct))

export async function coveredPart(parsed, source, payload = findPayload(parsed, source)) {
  if (!payload?.smime) return coveredMessage(parsed, source, payload)
  return payload.signed ? parseMessageSource(payload.signed.data) : { attachments: [] }
}
