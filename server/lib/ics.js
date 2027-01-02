import { findMeeting } from './meetingLink.js'
export function unfoldLines(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n')
}

export function parseProperty(line) {
  let i = 0
  let inQuote = false
  let colon = -1
  for (; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') inQuote = !inQuote
    else if (ch === ':' && !inQuote) { colon = i; break }
  }
  if (colon === -1) return null
  const head = line.slice(0, colon)
  const value = line.slice(colon + 1)
  const parts = []
  let cur = ''
  inQuote = false
  for (const ch of head) {
    if (ch === '"') { inQuote = !inQuote; continue }
    if (ch === ';' && !inQuote) { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  parts.push(cur)
  const rawName = parts[0].trim()
  const dot = rawName.lastIndexOf('.')
  const name = (dot >= 0 ? rawName.slice(dot + 1) : rawName).toUpperCase()
  const params = {}
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=')
    if (eq === -1) { params[p.trim().toUpperCase()] = ''; continue }
    params[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1)
  }
  return { name, params, value }
}

export function unescapeText(v) {
  return String(v || '').replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c))
}

export function escapeText(v) {
  return String(v || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,')
}

export const uidText = (uid) => unescapeText(String(uid || '').trim())

const UID_PROPERTY = /^(UID(?:;[^:\r\n]*)?:)(.*(?:\r?\n[ \t].*)*)/gim
const unfoldValue = (value) => value.replace(/\r?\n[ \t]/g, '')

export function withStoredUids(ics, stored) {
  const kept = new Map(Array.from(String(stored || '').matchAll(UID_PROPERTY), (m) => [uidText(unfoldValue(m[2])), unfoldValue(m[2])]))
  return String(ics).replace(UID_PROPERTY, (line, head, value) => {
    const written = unfoldValue(value)
    const next = kept.get(uidText(written)) ?? escapeText(uidText(written))
    return next === written ? line : head + next
  })
}

export const withEscapedUids = (ics) => withStoredUids(ics, '')

export const hasReservedUid = (ics) => Array.from(String(ics).matchAll(UID_PROPERTY), (m) => uidText(unfoldValue(m[2]))).some((uid) => /[\\,;\n]/.test(uid))

export function blocks(lines, comp) {
  const out = []
  let depth = 0
  let cur = null
  for (const line of lines) {
    if (/^BEGIN:/i.test(line)) {
      const name = line.slice(6).trim().toUpperCase()
      if (cur) { depth++; cur.push(line); continue }
      if (name === comp) { cur = [line]; depth = 0; continue }
    } else if (/^END:/i.test(line) && cur) {
      const name = line.slice(4).trim().toUpperCase()
      cur.push(line)
      if (depth === 0 && name === comp) { out.push(cur); cur = null; continue }
      depth--
      continue
    }
    if (cur) cur.push(line)
  }
  return out
}

export function rawBlocks(text, comp) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let cur = null
  let depth = 0
  for (const line of lines) {
    const begin = /^BEGIN:(.+)$/i.exec(line)
    const end = /^END:(.+)$/i.exec(line)
    if (begin) {
      if (cur) { depth++; cur.push(line); continue }
      if (begin[1].trim().toUpperCase() === comp) { cur = [line]; depth = 0; continue }
    }
    if (end && cur) {
      cur.push(line)
      if (depth === 0 && end[1].trim().toUpperCase() === comp) { out.push(cur.join('\r\n')); cur = null }
      else depth--
      continue
    }
    if (cur) cur.push(line)
  }
  return out
}

export function parseDateValue(value, params = {}) {
  const v = String(value || '').trim()
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v)
  if (!m) return null
  const allDay = !m[4] || params.VALUE === 'DATE'
  return {
    y: +m[1], mo: +m[2], d: +m[3],
    h: allDay ? 0 : +m[4], mi: allDay ? 0 : +m[5], s: allDay ? 0 : +(m[6] || 0),
    allDay,
    utc: !!m[7],
    tzid: !m[7] && !allDay && params.TZID ? params.TZID.replace(/^\//, '') : null
  }
}

const tzFormatters = new Map()
function tzFormatter(tz) {
  if (!tzFormatters.has(tz)) {
    tzFormatters.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }))
  }
  return tzFormatters.get(tz)
}

function tzOffset(tz, utcMs) {
  let f
  try { f = tzFormatter(tz) } catch { return null }
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]))
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
  return asUtc - utcMs
}

export function zonedToUtc(parts, tz) {
  const naive = Date.UTC(parts.y, parts.mo - 1, parts.d, parts.h, parts.mi, parts.s)
  const o1 = tzOffset(tz, naive)
  if (o1 === null) return null
  const o2 = tzOffset(tz, naive - o1)
  return naive - (o2 ?? o1)
}

function pad(n, w = 2) { return String(n).padStart(w, '0') }

export function formatForClient(parts) {
  if (!parts) return ''
  const date = `${pad(parts.y, 4)}${pad(parts.mo)}${pad(parts.d)}`
  if (parts.allDay) return date
  if (parts.utc) return `${date}T${pad(parts.h)}${pad(parts.mi)}${pad(parts.s)}Z`
  if (parts.tzid) {
    const ms = zonedToUtc(parts, parts.tzid)
    if (ms !== null) {
      const d = new Date(ms)
      return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
    }
  }
  return `${date}T${pad(parts.h)}${pad(parts.mi)}${pad(parts.s)}`
}

export function valueInFormOf(parts, like) {
  const date = `${pad(parts.y, 4)}${pad(parts.mo)}${pad(parts.d)}`
  if (like.allDay) return date
  let p = parts
  const offset = parts.utc && like.tzid ? tzOffset(like.tzid, toUtcMs(parts)) : null
  if (offset !== null) {
    const d = new Date(toUtcMs(parts) + offset)
    p = { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }
  }
  return `${pad(p.y, 4)}${pad(p.mo)}${pad(p.d)}T${pad(p.h)}${pad(p.mi)}${pad(p.s)}${like.utc ? 'Z' : ''}`
}

function toUtcMs(parts) {
  if (parts.tzid && !parts.utc && !parts.allDay) {
    const ms = zonedToUtc(parts, parts.tzid)
    if (ms !== null) return ms
  }
  return Date.UTC(parts.y, parts.mo - 1, parts.d, parts.h, parts.mi, parts.s)
}

export function durationParts(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(v || '').trim())
  if (!m) return null
  const sign = m[1] === '-' ? -1 : 1
  const days = Number(m[2] || 0) * 7 + Number(m[3] || 0)
  const seconds = Number(m[4] || 0) * 3600 + Number(m[5] || 0) * 60 + Number(m[6] || 0)
  return { days: sign * days, elapsed: sign * seconds * 1000 }
}

function parseDuration(v) {
  const parts = durationParts(v)
  return parts && parts.days * 86_400_000 + parts.elapsed
}

const MAX_ALARMS = 5

export function readAlarm({ ACTION, TRIGGER }) {
  if (!TRIGGER || !/^(DISPLAY|AUDIO)$/i.test(ACTION?.value.trim() || '')) return null
  const value = TRIGGER.value.trim()
  const offset = parseDuration(value)
  if (offset !== null) return { offset: offset / 1000, fromEnd: /^END$/i.test(TRIGGER.params.RELATED || '') }
  return /^\d{8}T\d{6}Z$/.test(value) ? { at: value } : null
}

const MAX_EXPLICIT_DATES = 4096

function readDates(property, target) {
  if (target.length >= MAX_EXPLICIT_DATES) return
  const values = property.value.split(',', MAX_EXPLICIT_DATES - target.length)
  for (const value of values) {
    const date = parseDateValue(value, property.params)
    if (!date || date.mo < 1 || date.mo > 12 || date.d < 1 || date.d > daysInMonth(date.y, date.mo)) continue
    if (date.h > 23 || date.mi > 59 || date.s > 59) continue
    target.push(date)
  }
}

export function parseEvents(ics) {
  const lines = unfoldLines(ics)
  const out = []
  for (const b of blocks(lines, 'VEVENT')) {
    const ev = { uid: '', summary: '', location: '', description: '', attendees: [], conference: [], exdates: [], rdates: [], series: false, rrule: null, dtstart: null, dtend: null, duration: null, recurrenceId: null, status: '', alarms: [] }
    let depth = 0
    let alarm = null
    for (const line of b.slice(1, -1)) {
      if (/^BEGIN:/i.test(line)) {
        if (depth === 0 && /^BEGIN:VALARM$/i.test(line.trim())) alarm = {}
        depth++
        continue
      }
      if (/^END:/i.test(line)) {
        depth--
        if (depth === 0 && alarm) {
          const read = readAlarm(alarm)
          if (read && ev.alarms.length < MAX_ALARMS) ev.alarms.push(read)
          alarm = null
        }
        continue
      }
      if (depth === 1 && alarm) {
        const q = parseProperty(line)
        if (q && (q.name === 'ACTION' || q.name === 'TRIGGER')) alarm[q.name] = q
      }
      if (depth > 0) continue
      const p = parseProperty(line)
      if (!p) continue
      switch (p.name) {
        case 'UID': ev.uid = p.value.trim(); break
        case 'CONFERENCE':
        case 'URL':
        case 'X-GOOGLE-CONFERENCE':
        case 'X-MICROSOFT-SKYPETEAMSMEETINGURL': ev.conference.push(unescapeText(p.value.trim())); break
        case 'SUMMARY': ev.summary = unescapeText(p.value); break
        case 'LOCATION': ev.location = unescapeText(p.value); break
        case 'DESCRIPTION': ev.description = unescapeText(p.value); break
        case 'STATUS': ev.status = p.value.trim().toUpperCase(); break
        case 'DTSTART': ev.dtstart = parseDateValue(p.value, p.params); break
        case 'DTEND': ev.dtend = parseDateValue(p.value, p.params); break
        case 'DURATION': ev.duration = parseDuration(p.value); break
        case 'RRULE': ev.rrule = p.value.trim(); break
        case 'RECURRENCE-ID': ev.recurrenceId = parseDateValue(p.value, p.params); break
        case 'EXRULE': ev.series = true; break
        case 'RDATE':
        case 'EXDATE':
          ev.series = true
          readDates(p, p.name === 'RDATE' ? ev.rdates : ev.exdates)
          break
        case 'ATTENDEE': {
          const m = /^mailto:(.+)$/i.exec(p.value.trim())
          if (m) ev.attendees.push(m[1].trim())
          break
        }
      }
    }
    if (ev.recurrenceId && ev.status === 'CANCELLED' && !ev.dtstart) ev.dtstart = ev.recurrenceId
    if (ev.dtstart) out.push(ev)
  }
  return out
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

function byNumbers(value, max) {
  if (!value) return null
  return [...new Set(value.split(',').map(Number))].filter((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= max)
}

function byDays(value) {
  if (!value) return null
  const found = new Map()
  for (const x of value.split(',')) {
    const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x.trim().toUpperCase())
    const n = m?.[1] ? parseInt(m[1], 10) : 0
    if (m && Math.abs(n) <= 53) found.set(`${n}${m[2]}`, { n, day: DAYS.indexOf(m[2]) })
  }
  return [...found.values()]
}

function parseRrule(s) {
  const r = {}
  for (const kv of String(s || '').split(';')) {
    const [k, v] = kv.split('=')
    if (k && v !== undefined) r[k.toUpperCase()] = v
  }
  return {
    freq: r.FREQ,
    interval: Math.max(1, parseInt(r.INTERVAL || '1', 10) || 1),
    count: r.COUNT ? parseInt(r.COUNT, 10) : null,
    until: r.UNTIL ? parseDateValue(r.UNTIL) : null,
    byday: byDays(r.BYDAY),
    bymonthday: byNumbers(r.BYMONTHDAY, 31),
    bymonth: byNumbers(r.BYMONTH, 12),
    bysetpos: byNumbers(r.BYSETPOS, 366)
  }
}

function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate() }
function withDate(parts, y, mo, d) { return { ...parts, y, mo, d } }
function occurrenceKey(p) {
  if (p.allDay) return dateKey(p)
  if (p.utc || p.tzid) return toUtcMs(p)
  return `${dateKey(p)}T${p.h}:${p.mi}:${p.s}`
}
function dateKey(p) { return `${p.y}-${p.mo}-${p.d}` }

function periodDates(rule, start, py, pmo, pd) {
  const set = periodSet(rule, start, py, pmo, pd)
  if (!rule.bysetpos || rule.freq === 'DAILY' || set.length === 0) return set
  const picked = new Set()
  for (const pos of rule.bysetpos) {
    const i = pos > 0 ? pos - 1 : set.length + pos
    if (i >= 0 && i < set.length) picked.add(i)
  }
  return [...picked].sort((x, y) => x - y).map(i => set[i])
}

const weekday = (y, mo, d) => new Date(Date.UTC(y, mo - 1, d)).getUTCDay()

function monthDaysOf(rule, n) {
  const out = new Set()
  for (const md of rule.bymonthday) {
    const d = md > 0 ? md : n + md + 1
    if (d >= 1 && d <= n) out.add(d)
  }
  return out
}

function bydayIn(rule, days) {
  const byWd = new Map()
  days.forEach((t, i) => {
    const wd = weekday(...t)
    if (!byWd.has(wd)) byWd.set(wd, [])
    byWd.get(wd).push(i)
  })
  const hit = new Set()
  for (const b of rule.byday) {
    const list = byWd.get(b.day) || []
    if (!b.n) { for (const i of list) hit.add(i); continue }
    const i = b.n > 0 ? list[b.n - 1] : list[list.length + b.n]
    if (i !== undefined) hit.add(i)
  }
  return [...hit].sort((x, y) => x - y).map(i => days[i])
}

function monthSpan(y, mo) {
  const n = daysInMonth(y, mo)
  return Array.from({ length: n }, (_, i) => [y, mo, i + 1])
}

function monthDates(rule, start, y, mo) {
  const n = daysInMonth(y, mo)
  let days
  if (rule.byday) {
    days = bydayIn(rule, monthSpan(y, mo))
    if (rule.bymonthday) { const md = monthDaysOf(rule, n); days = days.filter(t => md.has(t[2])) }
  } else if (rule.bymonthday) {
    const md = monthDaysOf(rule, n)
    days = [...md].sort((a, b) => a - b).map(d => [y, mo, d])
  } else {
    days = start.d <= n ? [[y, mo, start.d]] : []
  }
  return days
}

function periodSet(rule, start, py, pmo, pd) {
  const out = []
  if (rule.freq === 'DAILY') return [withDate(start, py, pmo, pd)]
  if (rule.freq === 'WEEKLY') {
    const base = new Date(Date.UTC(py, pmo - 1, pd))
    const dow = (base.getUTCDay() + 6) % 7
    const monday = new Date(base.getTime() - dow * 86400000)
    const days = rule.byday ? rule.byday.map(b => b.day) : [weekday(start.y, start.mo, start.d)]
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getTime() + i * 86400000)
      if (rule.bymonth && !rule.bymonth.includes(d.getUTCMonth() + 1)) continue
      if (days.includes(d.getUTCDay())) out.push(withDate(start, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()))
    }
    return out
  }
  if (rule.freq === 'MONTHLY') {
    if (rule.bymonth && !rule.bymonth.includes(pmo)) return []
    return monthDates(rule, start, py, pmo).map(t => withDate(start, ...t))
  }
  if (rule.freq === 'YEARLY') {
    if (rule.bymonth) {
      for (const mo of [...rule.bymonth].sort((a, b) => a - b)) {
        if (mo < 1 || mo > 12) continue
        out.push(...monthDates(rule, start, py, mo).map(t => withDate(start, ...t)))
      }
      return out
    }
    if (rule.byday) {
      const year = []
      for (let mo = 1; mo <= 12; mo++) year.push(...monthSpan(py, mo))
      let days = bydayIn(rule, year)
      if (rule.bymonthday) days = days.filter(t => monthDaysOf(rule, daysInMonth(t[0], t[1])).has(t[2]))
      return days.map(t => withDate(start, ...t))
    }
    if (rule.bymonthday) {
      for (let mo = 1; mo <= 12; mo++) {
        const md = monthDaysOf(rule, daysInMonth(py, mo))
        for (const d of [...md].sort((a, b) => a - b)) out.push(withDate(start, py, mo, d))
      }
      return out
    }
    if (start.d <= daysInMonth(py, start.mo)) out.push(withDate(start, py, start.mo, start.d))
    return out
  }
  return []
}

function advance(rule, y, mo, d) {
  const i = rule.interval
  if (rule.freq === 'DAILY') { const t = new Date(Date.UTC(y, mo - 1, d + i)); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()] }
  if (rule.freq === 'WEEKLY') { const t = new Date(Date.UTC(y, mo - 1, d + 7 * i)); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()] }
  if (rule.freq === 'MONTHLY') { const t = new Date(Date.UTC(y, mo - 1 + i, 1)); return [t.getUTCFullYear(), t.getUTCMonth() + 1, 1] }
  return [y + i, 1, 1]
}

const MAX_ITERATIONS = 20000

export function occurrenceStarts(ev, rangeEndMs, until = Infinity, info = {}) {
  const starts = ruleStarts(ev, rangeEndMs, until, info)
  if (!ev.rdates?.length && !ev.exdates.length) return starts
  const excluded = new Set(ev.exdates.map(occurrenceKey))
  const unique = new Map()
  for (const candidate of starts) {
    const key = occurrenceKey(candidate)
    if (!excluded.has(key) && !excluded.has(dateKey(candidate))) unique.set(key, candidate)
  }
  for (const date of ev.rdates ?? []) {
    if (until !== Infinity && Date.now() > until) break
    if (date.allDay !== ev.dtstart.allDay || toUtcMs(date) >= rangeEndMs) continue
    const key = occurrenceKey(date)
    if (!unique.has(key) && !excluded.has(key) && !excluded.has(dateKey(date))) unique.set(key, date)
  }
  const dates = [...unique.values()]
  return ev.rdates?.length ? dates.sort((a, b) => toUtcMs(a) - toUtcMs(b)) : dates
}

function ruleStarts(ev, rangeEndMs, until, info) {
  if (!ev.rrule) return [ev.dtstart]
  const rule = parseRrule(ev.rrule)
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) return [ev.dtstart]
  const start = ev.dtstart
  const startMs = toUtcMs(start)
  const untilMs = rule.until ? toUtcMs(rule.until.allDay ? { ...rule.until, h: 23, mi: 59, s: 59 } : rule.until) : Infinity
  const out = []
  let produced = 0
  let [py, pmo, pd] = rule.freq === 'MONTHLY' ? [start.y, start.mo, 1] : rule.freq === 'YEARLY' ? [start.y, 1, 1] : [start.y, start.mo, start.d]
  for (let guard = 0; guard < MAX_ITERATIONS; guard++) {
    if (until !== Infinity && Date.now() > until) return out
    for (const cand of periodDates(rule, start, py, pmo, pd)) {
      const ms = toUtcMs(cand)
      if (ms < startMs) continue
      if (ms > untilMs || (rule.count !== null && produced >= rule.count)) {
        info.ended = true
        return out
      }
      produced++
      if (ms >= rangeEndMs) return out
      out.push(cand)
    }
    ;[py, pmo, pd] = advance(rule, py, pmo, pd)
    if (!(Date.UTC(py, pmo - 1, pd) <= rangeEndMs + 366 * 86400000)) return out
  }
  return out
}

export function endParts(startParts, durMs) {
  if (startParts.allDay) {
    const t = new Date(Date.UTC(startParts.y, startParts.mo - 1, startParts.d) + durMs)
    return { ...startParts, y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() }
  }
  const ms = toUtcMs(startParts) + durMs
  if (startParts.tzid || startParts.utc) {
    const d = new Date(ms)
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), allDay: false, utc: true, tzid: null }
  }
  const d = new Date(ms)
  return { ...startParts, y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }
}

export function expandForRange(ics, rangeStartMs = -Infinity, rangeEndMs = Infinity, limit = null) {
  const spent = () => limit !== null && (out.length >= limit.max || Date.now() > limit.until)
  const evs = parseEvents(ics)
  const masters = evs.filter(e => !e.recurrenceId)
  const overrides = evs.filter(e => e.recurrenceId)
  const out = []
  const meetings = new Map()
  const meetingFor = (ev) => {
    if (!meetings.has(ev)) meetings.set(ev, findMeeting([ev.location, ev.description], ev.conference))
    return meetings.get(ev)
  }
  const durationOf = (ev) => {
    if (ev.dtend) return toUtcMs(ev.dtend) - toUtcMs(ev.dtstart)
    if (ev.duration !== null) return ev.duration
    return ev.dtstart.allDay ? 86400000 : 0
  }
  const emit = (ev, startParts, extra) => {
    const dur = durationOf(ev)
    const sMs = toUtcMs(startParts)
    const eMs = sMs + dur
    if (eMs <= rangeStartMs && !(dur === 0 && sMs >= rangeStartMs)) return
    if (sMs >= rangeEndMs) return
    const meeting = meetingFor(ev)
    out.push({
      ...(meeting ? { meeting } : {}),
      uid: ev.uid,
      summary: ev.summary,
      location: ev.location,
      description: ev.description,
      attendees: ev.attendees,
      ...(ev.alarms.length && ev.status !== 'CANCELLED' ? { alarms: ev.alarms } : {}),
      allDay: !!ev.dtstart.allDay,
      start: formatForClient(startParts),
      end: (ev.dtend || ev.duration !== null || ev.dtstart.allDay) ? formatForClient(endParts(startParts, dur)) : '',
      ...extra
    })
  }
  for (const m of masters) {
    if (spent()) break
    const own = overrides.filter(o => o.uid === m.uid)
    const recurring = !!m.rrule || m.series || own.length > 0
    const overridden = new Set(own.map(o => occurrenceKey(o.recurrenceId)))
    for (const st of occurrenceStarts(m, rangeEndMs, limit?.until)) {
      if (spent()) break
      if (recurring && overridden.has(occurrenceKey(st))) continue
      emit(m, st, recurring ? { recurring: true, rrule: m.rrule, recurrenceId: formatForClient(st) } : { recurring: false })
    }
    for (const o of own) {
      if (spent()) break
      if (o.status === 'CANCELLED') continue
      emit(o, o.dtstart, { recurring: true, rrule: m.rrule, recurrenceId: formatForClient(o.recurrenceId) })
    }
  }
  for (const o of overrides) {
    if (spent()) break
    if (masters.some(m => m.uid === o.uid) || o.status === 'CANCELLED') continue
    emit(o, o.dtstart, { recurring: true, recurrenceId: formatForClient(o.recurrenceId) })
  }
  return out
}

export function boundToMs(s, endOfDay = false) {
  if (!s) return endOfDay ? Infinity : -Infinity
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2}):?(\d{2}))?/.exec(String(s))
  if (!m) return endOfDay ? Infinity : -Infinity
  if (m[4]) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) + (endOfDay ? 86400000 : 0)
}

export function splitIcsByUid(ics) {
  const text = String(ics || '')
  const tzs = rawBlocks(text, 'VTIMEZONE')
  const tzById = new Map()
  for (const tz of tzs) {
    const m = /^TZID[^:\r\n]*:(.*)$/im.exec(tz.replace(/\r?\n[ \t]/g, ''))
    if (m) tzById.set(m[1].trim(), tz)
  }
  const groups = new Map()
  let anon = 0
  for (const ev of rawBlocks(text, 'VEVENT')) {
    const unfolded = ev.replace(/\r?\n[ \t]/g, '')
    const um = /^UID[^:\r\n]*:(.*)$/im.exec(unfolded)
    const uid = um ? um[1].trim() : `leoposta-import-${Date.now()}-${anon++}`
    if (!groups.has(uid)) groups.set(uid, { uid, events: [], hasUid: !!um })
    groups.get(uid).events.push(ev)
  }
  const out = []
  for (const g of groups.values()) {
    const needed = new Set()
    for (const ev of g.events) {
      for (const line of unfoldLines(ev)) {
        const id = parseProperty(line)?.params.TZID
        if (id) needed.add(id)
      }
    }
    const parts = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//leoposta//EN']
    for (const id of needed) if (tzById.has(id)) parts.push(tzById.get(id))
    for (const ev of g.events) {
      parts.push(g.hasUid ? ev : ev.replace(/^BEGIN:VEVENT/i, `BEGIN:VEVENT\r\nUID:${g.uid}`))
    }
    parts.push('END:VCALENDAR')
    out.push({ uid: g.uid, ics: parts.join('\r\n') + '\r\n' })
  }
  return out
}

const unfold = (text) => text.replace(/\r?\n[ \t]/g, '')

function isPublicZone(id) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: id })
    return true
  } catch {
    return false
  }
}

const zoneRules = (text) => text.split(/\r?\n/).filter((line) => !/^(TZID|LAST-MODIFIED|TZURL|X-)/i.test(line)).join('\n')
const MAX_ZONE_STEPS = 4096

function zoneIndex() {
  const names = new Map()
  const definitions = []
  let steps = 0

  function register(tz) {
    const text = unfold(tz)
    const id = /^TZID[^:\r\n]*:(.*)$/im.exec(text)?.[1].trim().replace(/\\([,;\\])/g, '$1') ?? tz
    const rules = zoneRules(text)
    let group = names.get(id)
    if (!group) {
      group = { byRules: new Map(), suffix: 2 }
      names.set(id, group)
    }
    const existing = group.byRules.get(rules)
    if (existing) return { id, name: existing }
    let name = id
    if (group.byRules.size) {
      group.isPublic ??= isPublicZone(id)
      if (group.isPublic) return { id, name }
      do {
        if (++steps > MAX_ZONE_STEPS) throw new RangeError('Too many conflicting time zones to export')
        name = id + '-' + group.suffix++
      } while (names.has(name))
      names.set(name, { byRules: new Map([[rules, name]]), suffix: 2 })
    }
    group.byRules.set(rules, name)
    definitions.push(name === id ? tz : text.replace(/^TZID([^:\r\n]*):.*$/im, (_, params) => 'TZID' + params + ':' + name.replace(/[,;\\]/g, '\\$&')))
    return { id, name }
  }
  return { register, definitions }
}

function renameZone(line, renamed) {
  const prop = parseProperty(line)
  if (!prop?.params.TZID || !renamed.has(prop.params.TZID)) return line
  const colon = line.length - prop.value.length - 1
  const head = line.slice(0, colon).replace(/"[^"]*"|(;TZID=)(?:"([^"]*)"|([^;"]+))/gi, (part, prefix, quoted, plain) => {
    const next = renamed.get(quoted ?? plain)
    return next === undefined ? part : prefix + (quoted === undefined ? next : '"' + next + '"')
  })
  return head + line.slice(colon)
}

export function mergeCalendars(list) {
  const zones = zoneIndex()
  const entries = []
  for (const ics of list) {
    const renamed = new Map()
    for (const tz of rawBlocks(ics, 'VTIMEZONE')) {
      const { id, name } = zones.register(tz)
      if (name !== id) renamed.set(id, name)
    }
    for (const component of ['VEVENT', 'VTODO', 'VJOURNAL']) {
      for (const entry of rawBlocks(ics, component)) {
        entries.push(renamed.size === 0 ? entry : unfoldLines(entry).map((line) => renameZone(line, renamed)).join('\r\n'))
      }
    }
  }
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//leoposta//EN', ...zones.definitions, ...entries, 'END:VCALENDAR'].join('\r\n') + '\r\n'
}
