import { unfoldLines, parseProperty, unescapeText, parseDateValue, formatForClient, rawBlocks, splitIcsByUid } from './ics.js'

const MAX_ICS_BYTES = 2 * 1024 * 1024
export const PARTSTATS = ['ACCEPTED', 'TENTATIVE', 'DECLINED']

function address(value) {
  const v = String(value || '').trim()
  return (/^mailto:/i.test(v) ? v.slice(7) : v).trim().toLowerCase()
}

function components(ics) {
  const lines = unfoldLines(ics)
  const stack = []
  let method = ''
  const events = []
  let current = null
  for (const line of lines) {
    const upper = line.slice(0, 6).toUpperCase()
    if (upper === 'BEGIN:') {
      const name = line.slice(6).trim().toUpperCase()
      stack.push(name)
      if (name === 'VEVENT' && stack.length === 2) { current = []; events.push(current) }
      continue
    }
    if (line.slice(0, 4).toUpperCase() === 'END:') {
      const name = stack.pop()
      if (name === 'VEVENT' && stack.length === 1) current = null
      continue
    }
    if (stack.length === 1 && stack[0] === 'VCALENDAR') {
      const p = parseProperty(line)
      if (p && p.name === 'METHOD') method = p.value.trim().toUpperCase()
    } else if (current && stack.length === 2) {
      const p = parseProperty(line)
      if (p) current.push({ line, p })
    }
  }
  return { method, events }
}

function mainEvent(events) {
  return events.find((e) => !e.some((x) => x.p.name === 'RECURRENCE-ID')) || events[0] || null
}

function first(ev, name) {
  const found = ev.find((x) => x.p.name === name)
  return found ? found.p : null
}

const FORBIDDEN_IN_ADDRESS = '<>"\'(),;:[]\\'

function plainAddress(a) {
  if (a.length < 3 || a.length > 254) return false
  const at = a.indexOf('@')
  if (at < 1 || at !== a.lastIndexOf('@') || at === a.length - 1) return false
  for (const c of a) if (c <= ' ' || c === '\u007f' || FORBIDDEN_IN_ADDRESS.includes(c)) return false
  return true
}

function person(p) {
  const a = address(p.value)
  return { address: plainAddress(a) ? a : '', name: p.params.CN ? p.params.CN.trim().slice(0, 200) : '' }
}

export function readInvitation(ics, ownAddresses) {
  if (!ics) return null
  const { method, events } = components(ics)
  const ev = mainEvent(events)
  if (!ev) return null
  const uid = first(ev, 'UID')?.value.trim() || ''
  const startProp = first(ev, 'DTSTART')
  const start = startProp ? parseDateValue(startProp.value, startProp.params) : null
  if (!uid || !start) return null
  const endProp = first(ev, 'DTEND')
  const end = endProp ? parseDateValue(endProp.value, endProp.params) : null
  const recurrence = first(ev, 'RECURRENCE-ID')
  const recurrenceParts = recurrence ? parseDateValue(recurrence.value, recurrence.params) : null
  const organizer = first(ev, 'ORGANIZER')
  const attendees = ev.filter((x) => x.p.name === 'ATTENDEE').map((x) => ({ ...person(x.p), partstat: (x.p.params.PARTSTAT || 'NEEDS-ACTION').trim().toUpperCase() }))
  const own = new Set((ownAddresses || []).map(address))
  const mine = attendees.find((a) => own.has(a.address))
  const sequence = parseInt(first(ev, 'SEQUENCE')?.value || '0', 10)
  return {
    method: method || 'PUBLISH',
    uid,
    sequence: Number.isFinite(sequence) ? sequence : 0,
    dtstamp: first(ev, 'DTSTAMP')?.value.trim() || '',
    summary: unescapeText(first(ev, 'SUMMARY')?.value || ''),
    location: unescapeText(first(ev, 'LOCATION')?.value || ''),
    start: formatForClient(start),
    end: end ? formatForClient(end) : '',
    allDay: !!start.allDay,
    recurring: !!first(ev, 'RRULE'),
    recurrenceId: recurrenceParts ? formatForClient(recurrenceParts) : '',
    organizer: organizer && person(organizer).address ? person(organizer) : null,
    attendees,
    own: mine ? { address: mine.address, partstat: mine.partstat } : null
  }
}

export function storableEvent(ics) {
  const { events } = components(ics)
  const ev = mainEvent(events)
  const uid = ev && first(ev, 'UID')?.value.trim()
  if (!uid) return null
  return splitIcsByUid(ics).find((o) => o.uid === uid) || null
}

function quoteParam(v) {
  return /[:;,\s]/.test(v) ? `"${v}"` : v
}

function serialize(name, params, value) {
  const head = [name, ...Object.entries(params).map(([k, v]) => (v === '' ? k : `${k}=${quoteParam(v)}`))].join(';')
  return `${head}:${value}`
}

function fold(line) {
  if (Buffer.byteLength(line) <= 75) return line
  const out = []
  let cur = ''
  let bytes = 0
  let limit = 75
  for (const ch of line) {
    const b = Buffer.byteLength(ch)
    if (bytes + b > limit) {
      out.push(cur)
      cur = ' '
      bytes = 1
      limit = 75
    }
    cur += ch
    bytes += b
  }
  out.push(cur)
  return out.join('\r\n')
}

function answered(p, partstat) {
  const params = { ...p.params, PARTSTAT: partstat }
  delete params.RSVP
  return serialize('ATTENDEE', params, p.value.trim())
}

export function withPartstat(ics, ownAddress, partstat) {
  const own = address(ownAddress)
  const stack = []
  const out = []
  for (const line of unfoldLines(ics)) {
    const upper = line.slice(0, 6).toUpperCase()
    if (upper === 'BEGIN:') stack.push(line.slice(6).trim().toUpperCase())
    else if (line.slice(0, 4).toUpperCase() === 'END:') stack.pop()
    else if (stack[stack.length - 1] === 'VEVENT' && line.slice(0, 8).toUpperCase() === 'ATTENDEE') {
      const p = parseProperty(line)
      if (p && p.name === 'ATTENDEE' && address(p.value) === own) { out.push(fold(answered(p, partstat))); continue }
    }
    out.push(fold(line))
  }
  while (out.length && out[out.length - 1] === '') out.pop()
  return out.join('\r\n') + '\r\n'
}

function stamp(now) {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

export function buildReply({ ics, ownAddress, partstat, now }) {
  const { events } = components(ics)
  const ev = mainEvent(events)
  if (!ev) return null
  const own = address(ownAddress)
  const copy = (name) => ev.filter((x) => x.p.name === name).slice(0, 1).map((x) => x.line)
  const mine = ev.find((x) => x.p.name === 'ATTENDEE' && address(x.p.value) === own)
  const attendee = mine ? answered(mine.p, partstat) : serialize('ATTENDEE', { PARTSTAT: partstat }, `mailto:${own}`)
  const zones = new Set()
  for (const x of ev) if (['DTSTART', 'DTEND', 'RECURRENCE-ID'].includes(x.p.name) && x.p.params.TZID) zones.add(x.p.params.TZID)
  const tzBlocks = rawBlocks(String(ics), 'VTIMEZONE').filter((tz) => {
    const id = unfoldLines(tz).map(parseProperty).find((p) => p && p.name === 'TZID')
    return id && zones.has(id.value.trim())
  })
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//leoposta//EN', 'METHOD:REPLY',
    ...tzBlocks.flatMap((tz) => tz.split('\r\n')),
    'BEGIN:VEVENT',
    ...copy('UID'),
    ...(copy('SEQUENCE').length ? copy('SEQUENCE') : ['SEQUENCE:0']),
    `DTSTAMP:${stamp(now)}`,
    ...copy('RECURRENCE-ID'),
    ...copy('DTSTART'), ...copy('DTEND'), ...copy('DURATION'),
    ...copy('SUMMARY'),
    ...copy('ORGANIZER'),
    attendee,
    'END:VEVENT', 'END:VCALENDAR'
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}

function isCalendarAttachment(a) {
  const type = String(a.contentType || '').toLowerCase()
  return type === 'text/calendar' || type === 'application/ics' || /\.ics$/i.test(String(a.filename || ''))
}

export function findCalendarPart(parsed) {
  const list = (parsed && parsed.attachments) || []
  const ordered = [
    ...list.filter((a) => String(a.contentType || '').toLowerCase() === 'text/calendar'),
    ...list.filter((a) => String(a.contentType || '').toLowerCase() !== 'text/calendar' && isCalendarAttachment(a))
  ]
  for (const a of ordered) {
    if (!a.content || a.content.length > MAX_ICS_BYTES) continue
    return Buffer.from(a.content).toString('utf8')
  }
  return null
}

export function storedState(found, ownAddress) {
  if (!found) return null
  const inv = readInvitation(found.ics, [ownAddress])
  return {
    href: found.href,
    etag: found.etag || '',
    sequence: inv ? inv.sequence : 0,
    dtstamp: inv ? inv.dtstamp : '',
    partstat: inv && inv.own ? inv.own.partstat : ''
  }
}

function putPlan(ics, stored) {
  return stored ? { op: 'put', ics, href: stored.href } : { op: 'put', ics }
}

export function planAdd({ ics, ownAddress, stored }) {
  const event = storableEvent(ics)
  if (!event) return null
  const keep = stored && stored.partstat && stored.partstat !== 'NEEDS-ACTION' ? withPartstat(event.ics, ownAddress, stored.partstat) : event.ics
  return putPlan(keep, stored)
}

const VERB = { ACCEPTED: 'Accepted', TENTATIVE: 'Tentative', DECLINED: 'Declined' }
const SENTENCE = { ACCEPTED: 'has accepted', TENTATIVE: 'has tentatively accepted', DECLINED: 'has declined' }

export function planReply({ inv, ics, ownAddress, partstat, stored, now }) {
  if (!PARTSTATS.includes(partstat)) throw new Error('partstat must be ACCEPTED, TENTATIVE or DECLINED')
  if (!inv || inv.method !== 'REQUEST') throw new Error('this mail is not an invitation that asks for an answer')
  if (!inv.own) throw new Error('your address is not among the attendees')
  if (!inv.organizer || !inv.organizer.address) throw new Error('the invitation names no organizer to answer')
  const me = inv.attendees.find((a) => a.address === inv.own.address)
  const who = (me && me.name) || inv.own.address
  const title = (inv.summary || '(untitled)').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) || '(untitled)'
  const mail = {
    to: [inv.organizer.address],
    subject: `${VERB[partstat]}: ${title}`,
    text: `${who} ${SENTENCE[partstat]} the invitation "${title}".\n`,
    icalEvent: { method: 'REPLY', content: buildReply({ ics, ownAddress, partstat, now }) }
  }
  let calendar = null
  if (partstat === 'DECLINED') {
    if (stored) calendar = { op: 'delete', href: stored.href }
  } else {
    const event = storableEvent(ics)
    if (event) calendar = putPlan(withPartstat(event.ics, ownAddress, partstat), stored)
  }
  return { mail, calendar }
}

export function planRemove({ inv, stored }) {
  if (!inv || inv.method !== 'CANCEL') throw new Error('this mail is not a cancellation')
  return stored ? { op: 'delete', href: stored.href } : null
}
