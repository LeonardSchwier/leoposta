import { splitRecipients } from './recipients'
import { ApiError, MailAPI, type ScheduledFull } from '../api'
import type { OutboundAttachment } from './attachments'
import { TRIED_AT_AN_UNKNOWN_TIME } from './sendId'
import {
  clearCompose, setComposeScheduled, setComposeTo, setComposeCc, setComposeBcc, setComposeSubject,
  setComposeBody, setComposeDraft, setComposing
} from '../store'

export interface UnsentMessage {
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  bodyHtml?: string
  inReplyTo?: string
  references?: string
  attachments?: OutboundAttachment[]
  scheduled?: string | null
  from?: string
}

export function openInCompose(m: UnsentMessage, source: { outboxId?: number, scheduledId?: string, account?: string, uid?: string, takenBack?: boolean, sendId?: string, attemptedAt?: string }): void {
  clearCompose()
  setComposeTo(m.to)
  setComposeCc(m.cc ?? [])
  setComposeBcc(m.bcc ?? [])
  setComposeSubject(m.subject)
  setComposeBody(m.body)
  setComposeScheduled(m.scheduled ?? null)
  setComposeDraft({
    attachments: m.attachments ?? [],
    ...(m.bodyHtml ? { bodyHtml: m.bodyHtml } : {}),
    ...(m.inReplyTo ? { inReplyTo: m.inReplyTo, references: m.references } : {}),
    ...(m.from ? { from: m.from } : {}),
    ...source
  })
  setComposing(true)
}

export function recipientList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
  if (typeof v === 'string') return splitRecipients(v)
  return []
}

type StoredScheduled = ScheduledFull & { scheduled?: string | null, status?: string, undo?: boolean }

export function scheduledForEdit(full: StoredScheduled): UnsentMessage {
  return {
    scheduled: full.undo || full.status === 'failed' || full.status === 'unknown' ? null : full.scheduled,
    ...(typeof full.from?.address === 'string' ? { from: full.from.address } : {}),
    to: recipientList(full.to),
    cc: recipientList(full.cc),
    bcc: recipientList(full.bcc),
    subject: full.subject === '(No Subject)' ? '' : (full.subject || ''),
    body: full.text || '',
    bodyHtml: full.html,
    inReplyTo: full.inReplyTo,
    references: full.references,
    attachments: Array.isArray(full.attachments) ? full.attachments : []
  }
}

export async function takeBack(id: string, full: StoredScheduled & { accountId?: string | null }): Promise<string> {
  const account = full.accountId || undefined
  if (full.status === 'sent') throw new ApiError('It was already sent.', 409)
  const m = scheduledForEdit(full)
  if (full.status === 'failed' || full.status === 'unknown') {
    openInCompose(m, { scheduledId: id, ...(account ? { account } : {}), ...(full.status === 'unknown' ? { attemptedAt: TRIED_AT_AN_UNKNOWN_TIME } : {}) })
    return ''
  }
  await MailAPI.cancelScheduled(id, account, 'pending')
  let uid: number | undefined
  let notice = ''
  try {
    const { scheduled, ...kept } = m
    const saved = await MailAPI.saveDraft(scheduled ? { ...kept, scheduled } : kept, account)
    uid = saved.uid
    if (saved.queued) notice = 'The mail server cannot be reached. A copy will appear in Drafts later: delete it there if you discard or send this message.'
    else if (!uid) notice = 'A copy is in Drafts: delete it there if you discard or send this message.'
  } catch (e) {
    notice = `The message is open, but no copy could be saved to Drafts: ${e instanceof Error ? e.message : String(e)}`
  }
  openInCompose(m, { ...(account ? { account } : {}), ...(uid ? { uid: String(uid), takenBack: true } : {}) })
  return notice
}
