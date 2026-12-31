import { newSendId } from './sendId'
import type { Invitation, Partstat } from './invitation'

const PREFIX = 'invitation-attempt-v1:'
const MAX_OPEN = 64
const ANSWERS: Partstat[] = ['ACCEPTED', 'TENTATIVE', 'DECLINED']
const UNAVAILABLE = 'Your reply delivery history is unavailable. Check Sent and restore browser storage before answering.'

export interface OpenAnswer { partstat: Partstat, sendId: string }

export async function attemptKey(owner: string, folder: string, mail: string, sourceId: string, inv: Invitation): Promise<string> {
  const id = sourceId.trim()
  const digest = inv.sourceDigest
  const origin = id ? ['message-id', id]
    : digest && /^[a-f0-9]{64}$/.test(digest) ? ['mime', digest]
      : ['imap', folder, mail]
  const identity = [owner, origin, inv.uid, inv.recurrenceId, inv.sequence, inv.dtstamp, inv.method, inv.organizer?.address, inv.own?.address]
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(identity)))
  return PREFIX + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function readAnswer(key: string): OpenAnswer | null {
  const raw = localStorage.getItem(key)
  if (raw === null) return null
  const match = /^([012]):([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(raw)
  if (!match) throw new Error(UNAVAILABLE)
  return { partstat: ANSWERS[Number(match[1])], sendId: match[2] }
}

export function startAnswer(key: string, partstat: Partstat, displayed: OpenAnswer | null): OpenAnswer {
  const known = readAnswer(key)
  if (known?.sendId !== displayed?.sendId || (known && known.partstat !== partstat)) throw new Error('Reopen the invitation to check the earlier answer.')
  if (known) return known
  if (Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).length >= MAX_OPEN) throw new Error(UNAVAILABLE)
  const sendId = newSendId()
  localStorage.setItem(key, ANSWERS.indexOf(partstat) + ':' + sendId)
  if (readAnswer(key)?.sendId !== sendId) throw new Error(UNAVAILABLE)
  return { partstat, sendId }
}

export function finishAnswer(key: string, sendId: string): void {
  if (readAnswer(key)?.sendId === sendId) localStorage.removeItem(key)
}
