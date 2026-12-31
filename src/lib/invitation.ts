import type { Meeting } from './meeting'

export type Partstat = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED'

export interface Invitation {
  offline?: boolean
  sourceDigest?: string
  method: string
  uid: string
  sequence: number
  dtstamp: string
  summary: string
  location: string
  meeting?: Meeting
  start: string
  end: string
  allDay: boolean
  recurring: boolean
  recurrenceId: string
  organizer: { address: string, name: string } | null
  attendees: { address: string, name: string, partstat: string }[]
  own: { address: string, partstat: string } | null
}

export interface StoredCopy {
  preview?: string
  href: string
  etag: string
  sequence: number
  dtstamp: string
  partstat: string
  conflict?: '' | 'organizer' | 'sender' | 'older'
  event?: Pick<Invitation, 'summary' | 'start' | 'end' | 'allDay' | 'organizer'>
}

export function conflictText(inv: Invitation, stored: StoredCopy, sender: string): string {
  const own = stored.event?.organizer?.address
  const named = inv.organizer?.address
  if (stored.conflict === 'older') return 'This mail is older than the event in your calendar.'
  if (stored.conflict === 'sender') return `This mail came from ${sender || 'an unknown address'}, not from ${named}, who organizes the event.`
  if (!own && !named) return 'Neither this mail nor the event in your calendar names an organizer, so Leoposta cannot tell if they belong together.'
  return `${own ? `The event in your calendar is organized by ${own}` : 'The event in your calendar has no organizer'}. This mail names ${named ? named : 'none'}.`
}

export interface InvitationView {
  status: string
  answer: boolean
  chosen: Partstat | null
  add: 'Add to Calendar' | 'Update in Calendar' | null
  remove: boolean
  needsSetup: boolean
}

const ANSWERED: Record<Partstat, string> = { ACCEPTED: 'You accepted', TENTATIVE: 'You tentatively accepted', DECLINED: 'You declined' }

function isPartstat(p: string): p is Partstat {
  return p === 'ACCEPTED' || p === 'TENTATIVE' || p === 'DECLINED'
}

function newer(inv: Invitation, stored: StoredCopy): boolean {
  if (inv.sequence !== stored.sequence) return inv.sequence > stored.sequence
  return !!inv.dtstamp && !!stored.dtstamp && inv.dtstamp > stored.dtstamp
}

export function invitationView(inv: Invitation, stored: StoredCopy | null, calendar: boolean): InvitationView {
  if (inv.method === 'CANCEL') {
    return { status: 'This event was cancelled', answer: false, chosen: null, add: null, remove: calendar && !!stored, needsSetup: false }
  }
  const answer = inv.method === 'REQUEST' && !!inv.own && !!inv.organizer
  const chosen = stored && isPartstat(stored.partstat) ? stored.partstat : null
  if (!calendar) return { status: '', answer, chosen: null, add: null, remove: false, needsSetup: true }
  const outdated = !!stored && newer(inv, stored)
  const add = !stored ? 'Add to Calendar' : outdated ? 'Update in Calendar' : null
  const status = outdated ? 'Newer than your calendar copy' : chosen ? ANSWERED[chosen] : stored ? 'In your calendar' : 'Not in your calendar'
  return { status, answer, chosen, add, remove: false, needsSetup: false }
}

export function pickCollection(list: { uri: string }[], preferred?: string, fallback?: string): string {
  if (preferred && list.some((c) => c.uri === preferred)) return preferred
  if (fallback && list.some((c) => c.uri === fallback)) return fallback
  return list[0]?.uri || ''
}

function toDate(v: string): { date: Date, floating: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v)
  if (!m) return null
  const parts: [number, number, number, number, number, number] = [+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)]
  return { date: new Date(Date.UTC(...parts)), floating: !m[7] }
}

export function formatWhen(inv: Pick<Invitation, 'start' | 'end' | 'allDay'>, locale?: string, timeZone?: string): string {
  const start = toDate(inv.start)
  if (!start) return ''
  const end = inv.end ? toDate(inv.end) : null
  const zone = (floating: boolean) => (floating || inv.allDay ? 'UTC' : timeZone)
  const day = (d: { date: Date, floating: boolean }) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: zone(d.floating) }).format(d.date)
  const time = (d: { date: Date, floating: boolean }) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone(d.floating) }).format(d.date)
  if (inv.allDay) {
    const last = end ? { date: new Date(end.date.getTime() - 86_400_000), floating: true } : null
    return last && day(last) !== day(start) ? `${day(start)} – ${day(last)}, all day` : `${day(start)}, all day`
  }
  if (!end) return `${day(start)}, ${time(start)}`
  return day(end) === day(start) ? `${day(start)}, ${time(start)} – ${time(end)}` : `${day(start)}, ${time(start)} – ${day(end)}, ${time(end)}`
}
