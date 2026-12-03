/**
 * Open unsent mail in Compose for editing: a message the server refused from
 * the offline outbox, or a scheduled mail whose sending failed. Compose
 * removes the original only after it sent, queued or saved the new version
 * (see `settleSource` in Compose.svelte), so closing Compose loses nothing.
 */
import type { OutboundAttachment } from './attachments'
import {
  clearCompose, setComposeTo, setComposeCc, setComposeBcc, setComposeSubject,
  setComposeBody, setComposeDraft, setComposing
} from '../store'

export interface UnsentMessage {
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  attachments?: OutboundAttachment[]
}

export function openInCompose(m: UnsentMessage, source: { outboxId?: number, scheduledId?: string, account?: string }): void {
  clearCompose()
  setComposeTo(m.to)
  setComposeCc(m.cc ?? [])
  setComposeBcc(m.bcc ?? [])
  setComposeSubject(m.subject)
  setComposeBody(m.body)
  setComposeDraft({ attachments: m.attachments ?? [], ...source })
  setComposing(true)
}

/** "a@x, b@y" or ["a@x"] (how scheduled mail stores recipients) as a list. */
export function recipientList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean)
  return []
}
