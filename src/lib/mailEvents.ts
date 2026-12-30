import { authVerdict, type AuthInfo } from './authCheck'

export interface FoundEvent {
  uid: string
  kind: 'booking' | 'date'
  title: string
  location: string
  start: string
  end: string
  allDay: boolean
  context: string
  ics: string
}

export interface EventMail {
  events?: FoundEvent[]
  pgp?: { encrypted?: boolean, decrypted?: boolean } | null
  auth?: AuthInfo | null
  fromAddress?: string
  flags?: string[]
}

export function offeredEvents(mail: EventMail, inJunk: boolean): FoundEvent[] {
  if (mail.pgp?.encrypted && !mail.pgp.decrypted) return []
  if (inJunk || mail.flags?.some((f) => f.toLowerCase() === '$junk' || f.toLowerCase() === 'junk')) return []
  if (authVerdict(mail.auth, mail.fromAddress || '').status === 'failed') return []
  return mail.events || []
}
