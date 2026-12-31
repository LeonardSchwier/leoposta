import { createHash } from 'node:crypto'
import { parseFromAddr, messageDate } from './address.js'
import { processPgp } from './pgp.js'
import { coveredPart, findPayload, readPayload } from './protectedMail.js'
import { senderOfMessage } from './smime/read.js'
import { listUnsubscribe } from './unsubscribe.js'
import { authResults } from './authResults.js'
import { findCalendarPart, readInvitation } from './invitation.js'
import { findMailEvents } from './mailEvents.js'
import { listAttachments, mergePgpAttachments, outsideAttachments, parseMessageSource } from './attachments.js'

export function headOfFetch(msg) {
  const from = parseFromAddr(msg.from?.[0] || msg.envelope?.from?.[0])
  return {
    id: msg.uid?.toString() || '',
    from: from.name || from.address || '',
    fromAddress: from.address || '',
    to: (msg.to || msg.envelope?.to || []).map((t) => t.address),
    cc: (msg.cc || msg.envelope?.cc || []).map((c) => c.address),
    bcc: (msg.bcc || msg.envelope?.bcc || []).map((b) => b.address),
    subject: msg.subject || msg.envelope?.subject || '(No Subject)',
    date: messageDate(msg),
    messageId: msg.envelope?.messageId || '',
  }
}

export function headOfEntry(entry, messageId = '') {
  return {
    id: entry.id,
    from: entry.from,
    fromAddress: entry.fromAddress,
    to: entry.to,
    cc: entry.cc,
    bcc: entry.bcc || [],
    subject: entry.subject,
    date: entry.date,
    messageId,
  }
}

export async function messageView({ head, source, flags, acct, folder, uid }) {
  let body = ''
  let bodyHtml = ''
  let attachments = []
  let pgpPayload = null
  let messageId = head.messageId
  let inReplyTo
  let references = []
  let replyTo = []
  let unsubscribe = null
  let bulk = false
  let auth = null
  let invitation = null
  let signerExpected = null
  let everything = []

  if (source) {
    try {
      const parsed = await parseMessageSource(source)
      if (parsed.messageId) messageId = parsed.messageId
      unsubscribe = listUnsubscribe(parsed.headerLines)
      bulk = (parsed.headerLines || []).some((h) => h.key === 'list-unsubscribe')
      auth = authResults(parsed.headerLines)
      if (typeof parsed.inReplyTo === 'string') inReplyTo = parsed.inReplyTo
      if (parsed.references) references = [].concat(parsed.references)
      if (parsed.replyTo) replyTo = parsed.replyTo.value.filter((a) => a.address).map((a) => (a.name ? `"${a.name.replace(/(["\\])/g, '\\$1')}" <${a.address}>` : a.address))
      if (parsed.html) bodyHtml = parsed.html
      if (parsed.text) body = parsed.text
      attachments.push(...listAttachments(parsed.attachments))
      signerExpected = senderOfMessage(parsed, head.fromAddress)
      pgpPayload = findPayload(parsed, source)
      everything = attachments
      if (pgpPayload && pgpPayload.hide.length) attachments = attachments.filter((_, i) => !pgpPayload.hide.includes(i))
      const covered = await coveredPart(parsed, source, pgpPayload)
      if (pgpPayload?.signed) attachments = outsideAttachments(attachments, parsed.attachments, covered.attachments || [])
      const calendarPart = findCalendarPart(covered)
      if (calendarPart) invitation = readInvitation(calendarPart, [acct.email])
      if (invitation && !messageId?.trim()) invitation.sourceDigest = createHash('sha256').update(source).digest('hex')
    } catch {
      pgpPayload = null
      invitation = null
      body = source.toString('utf-8')
    }
  }

  const pgpResult = pgpPayload ? await readPayload(pgpPayload, acct, signerExpected) : await processPgp(body, acct)
  const { parts: _parts, text, html, attachments: pgpAttachments, ...pgp } = pgpResult || {}
  const bound = text !== undefined
  const locked = !!(pgpResult && pgpResult.encrypted && !pgpResult.decrypted)
  const finalBody = bound ? text : (locked ? '' : body)
  const finalHtml = bound ? html : (locked ? '' : bodyHtml)
  const finalAttachments = bound ? mergePgpAttachments(attachments, pgpAttachments) : (locked && pgp.kind === 'smime' ? everything : attachments)
  const events = invitation || locked ? [] : findMailEvents({
    html: finalHtml, text: finalBody, subject: head.subject, messageDate: head.date,
    messageId: messageId || `${folder}/${uid}`, sender: head.fromAddress, bulk
  })
  return {
    id: head.id || String(uid),
    from: head.from,
    fromAddress: head.fromAddress,
    to: head.to, cc: head.cc, bcc: head.bcc,
    subject: head.subject,
    body: finalBody, bodyHtml: finalHtml,
    pgp: pgpResult ? pgp : null,
    date: head.date,
    flags,
    attachments: finalAttachments,
    messageId, inReplyTo, references, replyTo, unsubscribe, auth, invitation, events,
    folder, headers: {}
  }
}
