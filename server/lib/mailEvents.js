import { createHash } from 'node:crypto'
import { bookingsInHtml, ownTextOfHtml } from './mailMarkup.js'
import { datesInText } from './mailDates.js'
import { escapeText } from './ics.js'
import { fold } from './invitation.js'

const PREFIXES = ['re:', 'aw:', 'fwd:', 'fw:', 'wg:']
const HOUR = 3_600_000

function subjectTitle(subject) {
  let title = String(subject || '').slice(0, 300).trim()
  let prefix = ''
  do {
    title = title.slice(prefix.length).trim()
    prefix = PREFIXES.find((p) => title.toLowerCase().startsWith(p)) || ''
  } while (prefix)
  return title === '(No Subject)' ? '' : title.slice(0, 200)
}

function oneLine(value) {
  return String(value).split('\r').join(' ').split('\n').join(' ')
}

function plusHour(stamp) {
  const n = (from, to) => Number(stamp.slice(from, to))
  const d = new Date(Date.UTC(n(0, 4), n(4, 6) - 1, n(6, 8), n(9, 11), n(11, 13), n(13, 15)) + HOUR)
  const out = d.toISOString().replace(/[-:]/g, '').slice(0, 15)
  return stamp.endsWith('Z') ? `${out}Z` : out
}

function dateLine(name, value, allDay) {
  return allDay ? `${name};VALUE=DATE:${value}` : `${name}:${value}`
}

export function eventIcs({ uid, title, location, start, end, allDay, description, stamp }) {
  const until = end || (allDay ? '' : plusHour(start))
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//leoposta//EN', 'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    dateLine('DTSTART', start, allDay),
    ...(until ? [dateLine('DTEND', until, allDay)] : []),
    `SUMMARY:${escapeText(oneLine(title))}`,
    ...(location ? [`LOCATION:${escapeText(oneLine(location))}`] : []),
    ...(description ? [`DESCRIPTION:${escapeText(description)}`] : []),
    'END:VEVENT', 'END:VCALENDAR'
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}

export function findMailEvents({ html, text, subject, messageDate, messageId, sender, bulk }) {
  let found = bookingsInHtml(html).map((b) => ({ ...b, kind: 'booking', context: '' }))
  if (!found.length && !bulk) {
    const title = subjectTitle(subject) || 'Appointment'
    found = datesInText(`${subjectTitle(subject)}\n${ownTextOfHtml(html) ?? (text || '')}`, messageDate).map((d) => ({ ...d, kind: 'date', title, location: '', allDay: false, reference: '' }))
  }
  const sent = new Date(messageDate)
  const stamp = (Number.isNaN(sent.getTime()) ? new Date(0) : sent).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  return found.map(({ kind, title, location, start, end, allDay, context, reference }) => {
    const uid = `mail-${createHash('sha256').update(JSON.stringify([messageId, start, title])).digest('hex').slice(0, 32)}@leoposta.invalid`
    const description = [sender ? `Added from a mail from ${oneLine(sender)}.` : 'Added from a mail.', reference ? `Booking reference: ${reference}` : ''].filter(Boolean).join('\n')
    return { uid, kind, title, location, start, end, allDay, context, ics: eventIcs({ uid, title, location, start, end, allDay, description, stamp }) }
  })
}
