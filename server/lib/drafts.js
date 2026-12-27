import { scrubOutboundHtml } from './sanitize.js'
import { assertMailText, composeMail } from './mailBuild.js'
import { MailActionError } from './removal.js'
import { senderOf } from './sender.js'
import { newMessageId } from './sendRetry.js'
import { uidsWithMessageId } from './messageIdSearch.js'

export const DEFAULT_DRAFTS_NAME = 'Drafts'
export const DRAFT_FLAGS = ['\\Draft', '\\Seen']

const selectable = (m) => !(m.flags && m.flags.has && m.flags.has('\\Noselect'))

export async function findDraftsPath(client) {
  const mailboxes = (await client.list()).filter(selectable)
  const flagged = mailboxes.find((m) => m.specialUse === '\\Drafts')
  if (flagged) return flagged.path
  const named = mailboxes.find((m) => String(m.path).toLowerCase() === DEFAULT_DRAFTS_NAME.toLowerCase())
  return named ? named.path : null
}

export async function buildDraftSource(acct, { from, to, cc, bcc, subject, body, bodyHtml, inReplyTo, references, attachments, saveId } = {}) {
  assertMailText({ body, bodyHtml, attachments })
  const list = (v) => (Array.isArray(v) ? v.join(', ') : v) || undefined
  const mail = {
    from: senderOf(acct, from),
    to: list(to),
    cc: list(cc),
    bcc: list(bcc),
    subject: subject || '',
    text: body || ''
  }
  if (saveId) mail.messageId = newMessageId(mail.from?.address, saveId)
  if (typeof inReplyTo === 'string') mail.inReplyTo = inReplyTo
  if (typeof references === 'string') mail.references = references
  if (typeof bodyHtml === 'string' && bodyHtml) mail.html = scrubOutboundHtml(bodyHtml)
  if (Array.isArray(attachments) && attachments.length > 0) {
    mail.attachments = attachments.map((a) => ({
      filename: a.filename,
      content: a.content,
      encoding: 'base64',
      contentType: a.contentType || 'application/octet-stream'
    }))
  }
  const node = composeMail(mail)
  node.keepBcc = true
  return node.build()
}

export async function ensureDraftsPath(client) {
  const found = await findDraftsPath(client)
  if (found !== null) return found
  try {
    const created = await client.mailboxCreate(DEFAULT_DRAFTS_NAME)
    return (created && created.path) || DEFAULT_DRAFTS_NAME
  } catch (err) {
    throw new MailActionError(
      `There is no Drafts mailbox and it could not be created: ${(err && err.message) || err}`
    )
  }
}

export async function appendDraft(client, target, source) {
  let result
  try {
    result = await client.append(target, source, DRAFT_FLAGS, new Date())
  } catch (err) {
    if (err && err.responseText) {
      throw new MailActionError(`The server refused to save the draft to ${target}: ${err.responseText}`)
    }
    throw err
  }
  if (!result) throw new MailActionError(`The server refused to save the draft to ${target}`)
  return { folder: result.destination || target, uid: result.uid }
}

export async function discardDraft(client, draftsPath, uid, validity) {
  const lock = await client.getMailboxLock(draftsPath)
  try {
    if (validity != null && Number(client.mailbox?.uidValidity) !== Number(validity)) return { discarded: false }
    const msg = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true })
    if (!msg) return { discarded: false }
    const flags = msg.flags instanceof Set ? msg.flags : new Set(msg.flags || [])
    if (!flags.has('\\Draft')) {
      throw new MailActionError(`Message ${uid} in ${draftsPath} is not a draft; it was left alone`)
    }
    if (!(await client.messageDelete(String(uid), { uid: true }))) {
      throw new MailActionError('The server refused to delete the old draft')
    }
    return { discarded: true }
  } finally {
    lock.release()
  }
}

export async function discardEarlierSaves(client, saved, saveIds) {
  for (const saveId of saveIds) {
    for (const uid of await uidsWithMessageId(client, saved.folder, saveId)) {
      if (uid === saved.uid) continue
      try {
        await discardDraft(client, saved.folder, uid)
      } catch (err) {
        if (!(err instanceof MailActionError)) throw err
        console.error(`[drafts] could not remove the earlier copy ${uid}: ${err.message}`)
      }
    }
  }
}
