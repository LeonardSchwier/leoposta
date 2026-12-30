import { normalizeFlags, parseFromAddr, messageDate } from './address.js'
import { bodyStructureAttachments } from './attachments.js'

export const LIST_QUERY = {
  uid: true, internalDate: true, from: true, to: true, cc: true,
  subject: true, flags: true, envelope: true,
  bodyStructure: true, 'in-reply-to': true, references: true
}

export function listEntry(msg, folder) {
  const from = parseFromAddr(msg.from?.[0] || msg.envelope?.from?.[0])
  const to = (msg.to || msg.envelope?.to || []).map((t) => t.address)
  const cc = (msg.cc || msg.envelope?.cc || []).map((c) => c.address)
  const bcc = (msg.bcc || msg.envelope?.bcc || []).map((b) => b.address)
  const attachments = bodyStructureAttachments(msg.bodyStructure)
  const inReplyTo = msg['in-reply-to'] || msg['In-Reply-To'] || ''
  const references = msg.references || msg.References || ''
  const refIds = references.split('<').filter(Boolean)
  const id = msg.uid?.toString() || Date.now().toString()
  const threadId = inReplyTo || (refIds.length > 0 ? '<' + refIds[refIds.length - 1] : '') || id
  const entry = {
    id,
    threadId,
    from: from.name || from.address || '',
    fromAddress: from.address || '',
    to, cc, bcc,
    subject: msg.subject || msg.envelope?.subject || '(No Subject)',
    body: '', bodyHtml: '', snippet: '',
    date: messageDate(msg),
    flags: normalizeFlags(msg.flags),
    hasAttachment: attachments.length > 0,
    attachmentCount: attachments.length,
    attachments, folder, headers: {}
  }
  return { entry, attachments }
}
