import { findMeeting } from './meetingLink.js'
import { unfoldLines, parseProperty, unescapeText, parseDateValue, formatForClient, rawBlocks, splitIcsByUid, valueInFormOf, uidText, withStoredUids } from './ics.js'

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

const CONFERENCE_PROPS = ['CONFERENCE', 'URL', 'X-GOOGLE-CONFERENCE', 'X-MICROSOFT-SKYPETEAMSMEETINGURL']

function meetingOf(ev) {
  const values = (names) => ev.filter((x) => names.includes(x.p.name)).map((x) => unescapeText(x.p.value))
  const meeting = findMeeting([...values(['LOCATION']), ...values(['DESCRIPTION'])], values(CONFERENCE_PROPS).map((value) => value.trim()))
  return meeting ? { meeting } : {}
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
    ...meetingOf(ev),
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

export function fold(line) {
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

function split(ics) {
  const head = []
  const parts = []
  let current = null
  let depth = 0
  for (const line of unfoldLines(ics)) {
    const begin = /^BEGIN:(.*)$/i.exec(line)
    const end = /^END:(.*)$/i.exec(line)
    if (current) {
      current.lines.push(line)
      if (begin) depth++
      else if (end && depth-- === 0) current = null
    } else if (begin && begin[1].trim().toUpperCase() !== 'VCALENDAR') {
      current = { name: begin[1].trim().toUpperCase(), lines: [line] }
      depth = 0
      parts.push(current)
    } else if (line && !begin && !end && !/^METHOD[:;]/i.test(line)) head.push(line)
  }
  return { head, parts }
}

function join({ head, parts }) {
  return ['BEGIN:VCALENDAR', ...head, ...parts.flatMap((c) => c.lines), 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n'
}

function ownProps(component) {
  let depth = 0
  const out = []
  component.lines.slice(1, -1).forEach((line, i) => {
    if (/^BEGIN:/i.test(line)) depth++
    else if (/^END:/i.test(line)) depth--
    else if (depth === 0) {
      const p = parseProperty(line)
      if (p) out.push({ p, index: i + 1 })
    }
  })
  return out
}

function propOf(component, name) {
  return ownProps(component).find((x) => x.p.name === name)?.p || null
}

function dateKey(value, params) {
  return formatForClient(parseDateValue(value, params))
}

function dateOf(component) {
  const p = propOf(component, 'RECURRENCE-ID')
  return p ? dateKey(p.value, p.params) : ''
}

const isEvent = (c) => c.name === 'VEVENT'
const zoneOf = (c) => ownProps(c).find((x) => x.p.name === 'TZID')?.p.value.trim()

function withoutExclusions(master, dates) {
  const changed = new Map()
  for (const { p, index } of ownProps(master)) {
    if (p.name !== 'EXDATE') continue
    const values = p.value.split(',')
    const kept = values.filter((v) => !dates.has(dateKey(v, p.params)))
    if (kept.length !== values.length) changed.set(index, kept.length ? serialize('EXDATE', p.params, kept.join(',')) : '')
  }
  return { ...master, lines: master.lines.map((line, i) => changed.get(i) ?? line).filter(Boolean) }
}

function mergeOccurrences(storedIcs, incomingIcs) {
  const stored = split(storedIcs)
  const incoming = split(incomingIcs)
  const events = incoming.parts.filter(isEvent)
  const dates = new Set(events.map(dateOf))
  const zones = new Set(stored.parts.filter((c) => c.name === 'VTIMEZONE').map(zoneOf))
  const newZones = incoming.parts.filter((c) => c.name === 'VTIMEZONE' && !zones.has(zoneOf(c)))
  const kept = stored.parts.filter((c) => !isEvent(c) || !dates.has(dateOf(c))).map((c) => (isEvent(c) && !dateOf(c) ? withoutExclusions(c, dates) : c))
  return join({ head: stored.head, parts: [...newZones, ...kept, ...events] })
}

function excluding(master, date) {
  const excluded = ownProps(master).some(({ p }) => p.name === 'EXDATE' && p.value.split(',').some((v) => dateKey(v, p.params) === date))
  const start = propOf(master, 'DTSTART')
  const startParts = start && parseDateValue(start.value, start.params)
  const dateParts = parseDateValue(date)
  if (excluded || !startParts || !dateParts) return master
  const params = startParts.allDay ? { VALUE: 'DATE' } : startParts.tzid ? { TZID: start.params.TZID } : {}
  const nested = master.lines.findIndex((line, i) => i > 0 && /^(BEGIN|END):/i.test(line))
  return { ...master, lines: master.lines.toSpliced(nested, 0, serialize('EXDATE', params, valueInFormOf(dateParts, startParts))) }
}

function dropDate(stored, date) {
  const calendar = split(stored.ics)
  const parts = calendar.parts.filter((c) => !isEvent(c) || dateOf(c) !== date).map((c) => (isEvent(c) && !dateOf(c) ? excluding(c, date) : c))
  if (!parts.some(isEvent)) return { op: 'delete', href: stored.href }
  const unchanged = parts.length === calendar.parts.length && parts.every((c, i) => c === calendar.parts[i])
  return unchanged ? null : putPlan(join({ head: calendar.head, parts }), stored)
}

function answerIn(component, ownAddress) {
  const own = address(ownAddress)
  const mine = ownProps(component).find((x) => x.p.name === 'ATTENDEE' && address(x.p.value) === own)
  return mine?.p.params.PARTSTAT?.trim().toUpperCase() || ''
}

function eventPlan(ics, ownAddress, partstat, stored) {
  const event = storableEvent(ics)
  if (!event) return null
  const incoming = split(event.ics).parts.filter(isEvent)
  const occurrence = !!stored && incoming.every(dateOf)
  let answer = partstat
  if (!answer && stored) {
    const override = occurrence ? split(stored.ics).parts.find((c) => isEvent(c) && dateOf(c) === dateOf(incoming[0])) : null
    answer = (override && answerIn(override, ownAddress)) || stored.partstat
  }
  const answeredIcs = answer && answer !== 'NEEDS-ACTION' ? withPartstat(event.ics, ownAddress, answer) : event.ics
  return putPlan(occurrence ? mergeOccurrences(stored.ics, answeredIcs) : answeredIcs, stored)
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

function copyFor(ics, ownAddress, recurrenceId) {
  const calendar = split(ics)
  const override = recurrenceId && calendar.parts.find((c) => isEvent(c) && dateOf(c) === recurrenceId)
  const own = override ? readInvitation(join({ head: calendar.head, parts: [...calendar.parts.filter((c) => !isEvent(c)), override] }), [ownAddress]) : null
  return { copy: own || readInvitation(ics, [ownAddress]), exact: !recurrenceId || !!own }
}

const VOLATILE = new Set(['ATTENDEE', 'ORGANIZER', 'DTSTAMP', 'SEQUENCE', 'CREATED', 'LAST-MODIFIED'])
const DATES = new Set(['DTSTART', 'DTEND', 'RECURRENCE-ID'])

function comparable({ name, value, params }) {
  if (DATES.has(name)) return dateKey(value, params)
  return name === 'UID' ? uidText(value) : value.trim()
}

function contentKeys(ics) {
  return split(ics).parts.filter(isEvent).map((component) => {
    const properties = ownProps(component)
    const top = new Set(properties.map(({ index }) => index))
    const nested = component.lines.slice(1, -1).filter((_, i) => !top.has(i + 1))
    const stable = properties.filter(({ p }) => !VOLATILE.has(p.name))
      .map(({ p }) => `${p.name}:${comparable(p)}`).sort()
    return JSON.stringify([stable, nested])
  })
}

function changesNothing(inv, ics, storedIcs) {
  const event = storableEvent(ics)
  if (inv.method === 'CANCEL' || !event) return false
  const incoming = contentKeys(event.ics)
  const present = contentKeys(storedIcs)
  return incoming.every((k) => present.includes(k)) && (!!inv.recurrenceId || incoming.length === present.length)
}

function isOlder(inv, copy) {
  if (inv.sequence !== copy.sequence) return inv.sequence < copy.sequence
  return !!inv.dtstamp && !!copy.dtstamp && inv.dtstamp < copy.dtstamp
}

function conflictOf({ inv, ics, stored, copy, exact, sender }) {
  const named = inv.organizer?.address || ''
  if (named !== (copy.organizer?.address || '')) return 'organizer'
  if (changesNothing(inv, ics, stored.ics)) return ''
  if (!named) return 'organizer'
  if (address(sender) !== named) return 'sender'
  return exact && isOlder(inv, copy) ? 'older' : ''
}

export function describeStored({ inv, ics, stored, ownAddress, sender }) {
  if (!stored) return null
  const { copy, exact } = copyFor(stored.ics, ownAddress, inv.recurrenceId)
  const { summary, start, end, allDay, organizer } = copy
  return { ...stored, event: { summary, start, end, allDay, organizer }, conflict: conflictOf({ inv, ics, stored, copy, exact, sender }) }
}

export function storedState(found, ownAddress, recurrenceId = '') {
  if (!found) return null
  const inv = copyFor(found.ics, ownAddress, recurrenceId).copy
  const state = {
    href: found.href,
    etag: found.etag || '',
    sequence: inv ? inv.sequence : 0,
    dtstamp: inv ? inv.dtstamp : '',
    partstat: inv && inv.own ? inv.own.partstat : ''
  }
  return Object.defineProperty(state, 'ics', { value: found.ics })
}

export function findByUid(found, uid, ownAddress, recurrenceId) {
  const wanted = uidText(uid)
  const match = found.find((o) => {
    const inv = readInvitation(o.ics, [ownAddress])
    return !!inv && uidText(inv.uid) === wanted
  })
  return match ? storedState(match, ownAddress, recurrenceId) : null
}

function putPlan(ics, stored) {
  const written = withStoredUids(ics, stored?.ics)
  return stored ? { op: 'put', ics: written, href: stored.href } : { op: 'put', ics: written }
}

export function planAdd({ ics, ownAddress, stored }) {
  return eventPlan(ics, ownAddress, '', stored)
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
  if (partstat !== 'DECLINED') calendar = eventPlan(ics, ownAddress, partstat, stored)
  else if (stored) calendar = inv.recurrenceId ? dropDate(stored, inv.recurrenceId) : { op: 'delete', href: stored.href }
  return { mail, calendar }
}

export function planRemove({ inv, stored }) {
  if (!inv || inv.method !== 'CANCEL') throw new Error('this mail is not a cancellation')
  if (!stored) return null
  return inv.recurrenceId ? dropDate(stored, inv.recurrenceId) : { op: 'delete', href: stored.href }
}
