export interface EventEdit {
  summary: string
  location: string
  description: string
  attendees?: string[]
  allDay: boolean
  occurrenceStart: string
  start: string
  end: string
  rrule?: string | null
  zone?: string
  recurrenceId?: string
  timesOnly?: boolean
}

import { buildVTimezone, isKnownZone, utcToIcs, utcToWall, wallToIcs, wallToUtc } from './tz'
import { recipientAddress } from './recipients'

const DAY = 86_400_000

export function escText(v: string): string {
  return (v || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,')
}

export function fold(line: string): string {
  const enc = new TextEncoder()
  const out: string[] = []
  let cur = ''
  let bytes = 0
  for (const ch of line) {
    const b = enc.encode(ch).length
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0 }
    cur += ch
    bytes += b
  }
  out.push(cur)
  return out.join('\r\n ')
}

export function splitProp(line: string): { name: string, params: string, value: string } {
  let inQuote = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') inQuote = !inQuote
    else if (ch === ':' && !inQuote) {
      const head = line.slice(0, i)
      const semi = head.indexOf(';')
      return { name: (semi === -1 ? head : head.slice(0, semi)).toUpperCase(), params: semi === -1 ? '' : head.slice(semi), value: line.slice(i + 1) }
    }
  }
  return { name: '', params: '', value: '' }
}

interface TimeVal { kind: 'date' | 'utc' | 'local', ms: number }

function parseTime(value: string, params: string): TimeVal | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim())
  if (!m) return null
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0))
  if (!m[4] || /VALUE=DATE(?!-)/i.test(params)) return { kind: 'date', ms }
  return { kind: m[7] ? 'utc' : 'local', ms }
}

function formatTime(t: TimeVal): string {
  const d = new Date(t.ms)
  const p = (n: number) => String(n).padStart(2, '0')
  const date = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`
  if (t.kind === 'date') return date
  return `${date}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${t.kind === 'utc' ? 'Z' : ''}`
}

export function serverValueMs(v: string): number | null {
  const t = parseTime(v, '')
  if (!t) return null
  if (t.kind === 'date') { const d = new Date(t.ms); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime() }
  if (t.kind === 'utc') return t.ms
  const d = new Date(t.ms)
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime()
}

function wallMs(abs: number, kind: TimeVal['kind'], tz: string | null): number {
  if (kind === 'utc') return abs
  if (kind === 'local' && isKnownZone(tz)) {
    const w = utcToWall(abs, tz)
    return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s)
  }
  const d = new Date(abs)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds())
}

export function parseAttendee(entry: string): { address: string, name: string } {
  const address = recipientAddress(entry).replace(/^mailto:/i, '')
  const open = entry.lastIndexOf('<')
  const name = open > 0 ? entry.slice(0, open).trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1') : ''
  return { address, name }
}

function attendeeLine(entry: string): string {
  const { address, name } = parseAttendee(entry)
  const cn = (name || address.split('@')[0]).replace(/["\r\n]/g, '')
  return `ATTENDEE;CN=${/[;:,]/.test(cn) ? `"${cn}"` : cn};RSVP=TRUE:mailto:${address}`
}

export function addAttendees(ics: string, attendees: string[]): string {
  const lines = attendees.map((a) => fold(attendeeLine(a)))
  return ics.replace(/^END:VEVENT/m, () => [...lines, 'END:VEVENT'].join('\r\n'))
}

export function unfold(ics: string): string[] {
  return ics.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n')
}

function eventBlocks(lines: string[], uid?: string): { begin: number, end: number, override: boolean }[] {
  const out: { begin: number, end: number, override: boolean }[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!/^BEGIN:VEVENT$/i.test(lines[i].trim())) continue
    let depth = 0, j = i + 1, isUid = false, isOverride = false
    for (; j < lines.length; j++) {
      const l = lines[j].trim()
      if (/^BEGIN:/i.test(l)) depth++
      else if (/^END:VEVENT$/i.test(l) && depth === 0) break
      else if (/^END:/i.test(l)) depth--
      else if (depth === 0) {
        const p = splitProp(l)
        if (p.name === 'UID' && p.value.trim() === uid) isUid = true
        if (p.name === 'RECURRENCE-ID') isOverride = true
      }
    }
    if ((uid === undefined || isUid) && j < lines.length) out.push({ begin: i, end: j, override: isOverride })
    i = j
  }
  return out
}

function findMaster(lines: string[], uid: string): { begin: number, end: number } | null {
  return eventBlocks(lines, uid).find(b => !b.override) ?? null
}

function topProps(body: string[]): { name: string, params: string, value: string }[] {
  const out = []
  let depth = 0
  for (const l of body) {
    if (/^BEGIN:/i.test(l)) { depth++; continue }
    if (/^END:/i.test(l)) { depth--; continue }
    if (!depth) out.push(splitProp(l))
  }
  return out
}

function protectedDates(lines: string[], uid?: string): boolean {
  const blocks = eventBlocks(lines, uid)
  let hasRule = false
  let exceptions = false
  for (const block of blocks) {
    for (const prop of topProps(lines.slice(block.begin + 1, block.end))) {
      if (prop.name === 'RDATE' || prop.name === 'EXRULE') return true
      if (prop.name === 'RRULE' && !block.override && prop.value.trim()) hasRule = true
      if (prop.name === 'EXDATE' || prop.name === 'RECURRENCE-ID') exceptions = true
    }
  }
  return exceptions && !hasRule
}

export function needsSeriesReview(ics: string, uid: string): boolean {
  return protectedDates(unfold(ics), uid)
}

function tzidOf(params: string): string | null {
  const m = /;TZID=("?)([^";:]+)\1/i.exec(params)
  return m ? m[2].replace(/^\//, '') : null
}

function findOverride(lines: string[], uid: string, recurrenceId: string): { begin: number, end: number } | null {
  const wanted = serverValueMs(recurrenceId)
  return eventBlocks(lines, uid).filter(b => b.override).find(b => {
    const p = topProps(lines.slice(b.begin + 1, b.end)).find(x => x.name === 'RECURRENCE-ID')
    const t = p && parseTime(p.value, p.params)
    if (!p || !t) return false
    const tz = tzidOf(p.params)
    if (t.kind !== 'local' || !isKnownZone(tz)) return serverValueMs(p.value) === wanted
    const d = new Date(t.ms)
    return wallToUtc({ y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }, tz) === wanted
  }) ?? null
}

export function hasOverride(ics: string, uid: string, recurrenceId: string): boolean {
  return !!findOverride(unfold(ics), uid, recurrenceId)
}

interface Start { params: string, t: TimeVal }

function moveExceptions(lines: string[], uid: string, from: Start, to: Start, oldLength: number | null, newLength: number): string[] {
  const by = to.t.ms - from.t.ms
  if (by === 0 && to.t.kind === from.t.kind && to.params === from.params) return lines
  const tz = tzidOf(from.params)
  const read = (value: string, params: string): number | null => {
    const t = parseTime(value, params)
    if (!t) return null
    return t.kind === 'utc' && from.t.kind === 'local' ? wallMs(t.ms, 'local', tz) : t.ms
  }
  const write = (name: string, values: number[]) => `${name}${to.params}:${values.map(ms => formatTime({ kind: to.t.kind, ms })).join(',')}`
  const moved = (line: string): string => {
    const p = splitProp(line)
    const values = p.value.split(',').map(v => read(v, p.params))
    return values.every((v): v is number => v !== null) ? write(p.name, values.map(v => v + by)) : line
  }
  const out = [...lines]
  for (const block of eventBlocks(lines, uid)) {
    const index = new Map<string, number>()
    let depth = 0
    for (let i = block.begin + 1; i < block.end; i++) {
      if (/^BEGIN:/i.test(out[i])) depth++
      else if (/^END:/i.test(out[i])) depth--
      else if (!depth) {
        const name = splitProp(out[i]).name
        if (!block.override) { if (name === 'EXDATE' || name === 'RDATE') out[i] = moved(out[i]) }
        else if (name === 'RECURRENCE-ID' || name === 'DTSTART' || name === 'DTEND') index.set(name, i)
      }
    }
    const at = (name: string) => {
      const i = index.get(name)
      if (i === undefined) return null
      const p = splitProp(lines[i])
      return read(p.value, p.params)
    }
    const id = at('RECURRENCE-ID')
    const start = at('DTSTART')
    const end = at('DTEND')
    const own = index.get('RECURRENCE-ID')
    if (own !== undefined) out[own] = moved(out[own])
    if (id === null || start !== id) continue
    out[index.get('DTSTART')!] = write('DTSTART', [start + by])
    if (end !== null) {
      const length = end - start === oldLength || to.t.kind !== from.t.kind ? newLength : end - start
      out[index.get('DTEND')!] = write('DTEND', [start + by + length])
    }
  }
  return out
}

export function masterStartInfo(ics: string, uid: string): { kind: 'date' | 'utc' | 'local', tzid: string | null } | null {
  const lines = unfold(ics)
  const m = findMaster(lines, uid)
  if (!m) return null
  const p = topProps(lines.slice(m.begin + 1, m.end)).find(x => x.name === 'DTSTART')
  const t = p && parseTime(p.value, p.params)
  if (!p || !t) return null
  return { kind: t.kind, tzid: t.kind === 'local' ? tzidOf(p.params) : null }
}

export function masterStartLocalDate(ics: string, uid: string): string | null {
  const lines = unfold(ics)
  const m = findMaster(lines, uid)
  if (!m) return null
  const p = topProps(lines.slice(m.begin + 1, m.end)).find(x => x.name === 'DTSTART')
  const t = p && parseTime(p.value, p.params)
  if (!p || !t) return null
  const d = new Date(t.ms)
  let local: Date
  if (t.kind === 'date' || (t.kind === 'local' && !isKnownZone(tzidOf(p.params)))) {
    local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  } else if (t.kind === 'utc') {
    local = d
  } else {
    local = new Date(wallToUtc({ y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }, tzidOf(p.params)!))
  }
  return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`
}

const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

export function weeklyStartMismatch(ics: string, uid: string): string | null {
  const lines = unfold(ics)
  const m = findMaster(lines, uid)
  if (!m) return null
  const props = topProps(lines.slice(m.begin + 1, m.end))
  const rrule = props.find(x => x.name === 'RRULE')?.value.toUpperCase() || ''
  const ds = props.find(x => x.name === 'DTSTART')
  if (!/(^|;)FREQ=WEEKLY(;|$)/.test(rrule) || !ds) return null
  const by = /(?:^|;)BYDAY=([^;]+)/.exec(rrule)
  const dm = /^(\d{4})(\d{2})(\d{2})/.exec(ds.value.trim())
  if (!by || !dm) return null
  const wd = WD[new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3])).getUTCDay()]
  return by[1].split(',').some(d => d.trim().replace(/^[+-]?\d+/, '') === wd) ? null : wd
}

export function patchEventICS(ics: string, uid: string, edit: EventEdit): string | null {
  const lines = unfold(ics)
  if (protectedDates(lines, uid)) return null
  const override = edit.recurrenceId ? findOverride(lines, uid, edit.recurrenceId) : null
  const found = override ?? findMaster(lines, uid)
  if (!found) return null
  const { begin, end } = found
  const rule = override ? undefined : edit.rrule

  const body = lines.slice(begin + 1, end)
  let dtstart: Start | null = null
  let dtend: TimeVal | null = null
  let duration = false
  let sequence = 0
  let hadRule = false
  {
    let depth = 0
    for (const l of body) {
      if (/^BEGIN:/i.test(l)) { depth++; continue }
      if (/^END:/i.test(l)) { depth--; continue }
      if (depth) continue
      const p = splitProp(l)
      if (p.name === 'DTSTART') { const t = parseTime(p.value, p.params); if (t) dtstart = { params: p.params, t } }
      if (p.name === 'DTEND') dtend = parseTime(p.value, p.params)
      if (p.name === 'DURATION') duration = true
      if (p.name === 'SEQUENCE') sequence = parseInt(p.value, 10) || 0
      if (p.name === 'RRULE') hadRule = true
    }
  }

  let newStartMs = serverValueMs(edit.start)
  let newEndMs = serverValueMs(edit.end)
  let { start: startValue, end: endValue } = edit
  const occMs = serverValueMs(edit.occurrenceStart)
  if (newStartMs === null || newEndMs === null) return null

  const removeRule = rule === null
  const willHaveRule = rule === undefined ? hadRule : !!rule
  const zone = isKnownZone(edit.zone) ? edit.zone : null
  const wasAllDay = dtstart?.t.kind === 'date'
  if (hadRule && !removeRule && dtstart && occMs !== null && wasAllDay !== edit.allDay) {
    const occurrence = wallMs(occMs, dtstart.t.kind, tzidOf(dtstart.params))
    const back = Math.floor(occurrence / DAY) - Math.floor(dtstart.t.ms / DAY)
    const earlier = (ms: number) => { const d = new Date(ms); d.setDate(d.getDate() - back); return d.getTime() }
    newStartMs = earlier(newStartMs)
    newEndMs = earlier(newEndMs)
    const value = (ms: number) => edit.allDay ? formatTime({ kind: 'date', ms: wallMs(ms, 'date', null) }) : utcToIcs(ms)
    startValue = value(newStartMs)
    endValue = value(newEndMs)
  }
  const toZone = !!zone && willHaveRule && !edit.allDay &&
    ((!hadRule && (!dtstart || dtstart.t.kind === 'utc' || wasAllDay)) || (hadRule && wasAllDay))

  let timeLines: string[]
  const dur = newEndMs - newStartMs
  if (toZone && zone) {
    timeLines = [`DTSTART;TZID=${zone}:${wallToIcs(utcToWall(newStartMs, zone))}`, `DTEND;TZID=${zone}:${wallToIcs(utcToWall(newEndMs, zone))}`]
  } else if (removeRule && hadRule && dtstart && wasAllDay === edit.allDay) {
    const ds = dtstart
    const at = (abs: number): TimeVal => ({ kind: ds.t.kind, ms: wallMs(abs, ds.t.kind, tzidOf(ds.params)) })
    timeLines = [`DTSTART${ds.params}:${formatTime(at(newStartMs))}`]
    if (dtend || duration || dur > 0 || edit.allDay) timeLines.push(`DTEND${ds.params}:${formatTime(at(newEndMs))}`)
  } else if (dtstart && occMs !== null && wasAllDay === edit.allDay) {
    const tz = tzidOf(dtstart.params)
    const kind = dtstart.t.kind
    const wall = (ms: number) => wallMs(ms, kind, tz)
    const delta = wall(newStartMs) - wall(occMs)
    const length = wall(newEndMs) - wall(newStartMs)
    const s: TimeVal = { kind, ms: dtstart.t.ms + delta }
    const unchangedEnd = delta === 0 && dtend && dtend.ms - dtstart.t.ms === length
    const e: TimeVal = unchangedEnd && dtend ? dtend : { kind, ms: s.ms + length }
    const params = dtstart.params
    timeLines = [`DTSTART${params}:${formatTime(s)}`]
    if (dtend || duration || dur > 0 || edit.allDay) timeLines.push(`DTEND${params}:${formatTime(e)}`)
  } else {
    timeLines = edit.allDay
      ? [`DTSTART;VALUE=DATE:${startValue}`, `DTEND;VALUE=DATE:${endValue}`]
      : [`DTSTART:${startValue}`, `DTEND:${endValue}`]
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const replaced = new Set(['DTSTART', 'DTEND', 'DURATION', 'DTSTAMP', 'LAST-MODIFIED', 'SEQUENCE'])
  if (!edit.timesOnly) for (const name of ['SUMMARY', 'LOCATION', 'DESCRIPTION', 'ATTENDEE']) replaced.add(name)
  if (rule !== undefined) replaced.add('RRULE')
  if (removeRule) { replaced.add('EXDATE'); replaced.add('RDATE') }
  const kept: string[] = []
  let depth = 0
  for (const l of body) {
    if (/^BEGIN:/i.test(l)) { depth++; kept.push(l); continue }
    if (/^END:/i.test(l)) { depth--; kept.push(l); continue }
    if (depth === 0 && replaced.has(splitProp(l).name)) continue
    kept.push(l)
  }
  const origAttendees = new Map<string, string>()
  for (const l of body) {
    const p = splitProp(l)
    if (p.name === 'ATTENDEE') origAttendees.set(p.value.replace(/^mailto:/i, '').trim().toLowerCase(), l)
  }
  const props = [
    `DTSTAMP:${stamp}`,
    `LAST-MODIFIED:${stamp}`,
    `SEQUENCE:${sequence + 1}`,
    ...timeLines,
    rule ? `RRULE:${rule}` : null,
    ...(edit.timesOnly ? [] : [
      edit.summary ? `SUMMARY:${escText(edit.summary)}` : null,
      edit.location ? `LOCATION:${escText(edit.location)}` : null,
      edit.description ? `DESCRIPTION:${escText(edit.description)}` : null,
      ...(edit.attendees || []).map((a) => origAttendees.get(parseAttendee(a).address.toLowerCase()) ?? attendeeLine(a))
    ])
  ].filter((x): x is string => !!x)

  const firstNested = kept.findIndex((l) => /^BEGIN:/i.test(l))
  const at = firstNested === -1 ? kept.length : firstNested
  const newBody = [...kept.slice(0, at), ...props, ...kept.slice(at)]
  let out = [...lines.slice(0, begin + 1), ...newBody, ...lines.slice(end)]
  if (hadRule && !removeRule && dtstart) {
    const read = (line: string): Start | null => {
      const p = splitProp(line)
      const t = parseTime(p.value, p.params)
      return t && { params: p.params, t }
    }
    const next = read(timeLines[0])
    const nextEnd = timeLines[1] ? read(timeLines[1]) : null
    if (next) out = moveExceptions(out, uid, dtstart, next, dtend ? dtend.ms - dtstart.t.ms : null, nextEnd ? nextEnd.t.ms - next.t.ms : 0)
  }
  if (removeRule) {
    const drop = eventBlocks(out, uid).filter(b => b.override)
    for (const b of drop.reverse()) out.splice(b.begin, b.end - b.begin + 1)
  }
  if (toZone && zone && !hasVTimezone(out, zone)) {
    const firstEvent = out.findIndex(l => /^BEGIN:VEVENT$/i.test(l.trim()))
    out.splice(firstEvent, 0, ...buildVTimezone(zone, new Date(newStartMs).getUTCFullYear()))
  }
  out = out.filter((l) => l.trim() !== '')
  return out.map(fold).join('\r\n') + '\r\n'
}

function hasVTimezone(lines: string[], tz: string): boolean {
  let inTz = false
  for (const l of lines) {
    const t = l.trim()
    if (/^BEGIN:VTIMEZONE$/i.test(t)) inTz = true
    else if (/^END:VTIMEZONE$/i.test(t)) inTz = false
    else if (inTz) { const p = splitProp(t); if (p.name === 'TZID' && p.value.trim().replace(/^\//, '') === tz) return true }
  }
  return false
}

export type Reminder = number | '' | 'keep'

export interface AlarmBlock { begin: number, end: number, offset: number | null, shown: boolean }

export function alarmsIn(lines: string[], block: { begin: number, end: number }): AlarmBlock[] {
  const out: AlarmBlock[] = []
  for (let i = block.begin + 1; i < block.end; i++) {
    if (!/^BEGIN:VALARM$/i.test(lines[i].trim())) continue
    let end = i + 1
    while (end < block.end && !/^END:VALARM$/i.test(lines[end].trim())) end++
    const props = lines.slice(i + 1, end).map(splitProp)
    const action = props.find((p) => p.name === 'ACTION')?.value.trim().toUpperCase()
    const trigger = props.find((p) => p.name === 'TRIGGER')
    const m = trigger && !/RELATED=END/i.test(trigger.params) && /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(trigger.value.trim())
    const offset = m ? (m[1] === '-' ? -1 : 1) * ((Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 86400 + Number(m[4] ?? 0) * 3600 + Number(m[5] ?? 0) * 60 + Number(m[6] ?? 0)) || 0 : null
    out.push({ begin: i, end, offset, shown: action === 'DISPLAY' || action === 'AUDIO' })
    i = end
  }
  return out
}

function reminderBlock(lines: string[], uid: string, recurrenceId?: string) {
  return (recurrenceId ? findOverride(lines, uid, recurrenceId) : null) ?? findMaster(lines, uid)
}

export function reminderOf(ics: string, uid: string, recurrenceId?: string): Reminder {
  const lines = unfold(ics)
  const block = reminderBlock(lines, uid, recurrenceId)
  const alarms = block ? alarmsIn(lines, block).filter((a) => a.shown) : []
  if (!alarms.length) return ''
  return alarms.length === 1 && alarms[0].offset !== null ? alarms[0].offset : 'keep'
}

export function duration(seconds: number): string {
  const size = Math.abs(seconds)
  const days = Math.floor(size / 86400)
  const hours = Math.floor(size % 86400 / 3600)
  const minutes = Math.floor(size % 3600 / 60)
  const time = hours || minutes ? `T${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}` : ''
  return `${seconds < 0 ? '-' : ''}P${days ? `${days}D` : ''}${time || (days ? '' : 'T0M')}`
}

export function setReminder(ics: string, uid: string, offset: number | '', recurrenceId?: string): string {
  const lines = unfold(ics)
  const block = reminderBlock(lines, uid, recurrenceId)
  if (!block) return ics
  const added = offset === '' ? [] : ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', `TRIGGER:${duration(offset)}`, 'END:VALARM']
  lines.splice(block.end, 0, ...added)
  for (const alarm of alarmsIn(lines, { begin: block.begin, end: block.end }).filter((a) => a.shown).reverse()) lines.splice(alarm.begin, alarm.end - alarm.begin + 1)
  return lines.filter((l) => l.trim() !== '').map(fold).join('\r\n') + '\r\n'
}

interface Occurrence { lines: string[], master: { begin: number, end: number }, body: string[], params: string, value: string, start: TimeVal }

function occurrenceOf(ics: string, uid: string, recurrenceId: string): Occurrence | null {
  const lines = unfold(ics)
  if (protectedDates(lines, uid)) return null
  const master = findMaster(lines, uid)
  const wanted = serverValueMs(recurrenceId)
  if (!master || wanted === null) return null
  const body = lines.slice(master.begin + 1, master.end)
  const first = topProps(body).find((p) => p.name === 'DTSTART')
  const start = first && parseTime(first.value, first.params)
  if (!first || !start) return null
  const tz = tzidOf(first.params)
  let value = recurrenceId
  if (start.kind === 'local' && isKnownZone(tz)) {
    const on = utcToWall(wanted, tz)
    const time = new Date(start.ms)
    value = formatTime({ kind: 'local', ms: Date.UTC(on.y, on.mo - 1, on.d, time.getUTCHours(), time.getUTCMinutes(), time.getUTCSeconds()) })
  } else if (start.kind === 'utc') value = utcToIcs(wanted)
  else {
    const given = parseTime(recurrenceId, '')
    if (given) value = formatTime({ kind: start.kind, ms: given.ms })
  }
  return { lines, master, body, params: first.params, value, start }
}

export const join = (lines: string[]) => lines.filter((l) => l.trim() !== '').map(fold).join('\r\n') + '\r\n'

export function addOverride(ics: string, uid: string, recurrenceId: string): string | null {
  const found = occurrenceOf(ics, uid, recurrenceId)
  if (!found) return null
  const { lines, master, body, params, value, start } = found
  if (findOverride(lines, uid, recurrenceId)) return ics
  const own = parseTime(value, params)
  if (!own) return null
  const end = topProps(body).find((p) => p.name === 'DTEND')
  const ended = end && parseTime(end.value, end.params)
  const dropped = new Set(['RRULE', 'EXDATE', 'RDATE', 'DTSTART', 'DTEND', 'RECURRENCE-ID'])
  const kept: string[] = []
  let depth = 0
  for (const line of body) {
    if (/^BEGIN:/i.test(line)) depth++
    else if (/^END:/i.test(line)) depth--
    else if (depth === 0 && dropped.has(splitProp(line).name)) continue
    kept.push(line)
  }
  const times = [`RECURRENCE-ID${params}:${value}`, `DTSTART${params}:${value}`]
  if (ended) times.push(`DTEND${params}:${formatTime({ kind: own.kind, ms: own.ms + (ended.ms - start.ms) })}`)
  const nested = kept.findIndex((l) => /^BEGIN:/i.test(l))
  const at = nested === -1 ? kept.length : nested
  lines.splice(master.end + 1, 0, 'BEGIN:VEVENT', ...kept.slice(0, at), ...times, ...kept.slice(at), 'END:VEVENT')
  return join(lines)
}

export function removeOccurrence(ics: string, uid: string, recurrenceId: string): string | null {
  const found = occurrenceOf(ics, uid, recurrenceId)
  if (!found) return null
  const { lines, master, params, value } = found
  const override = findOverride(lines, uid, recurrenceId)
  if (override && lines.slice(override.begin, override.end).some((l) => /^RECURRENCE-ID[^:]*;RANGE=/i.test(l))) return null
  if (override) lines.splice(override.begin, override.end - override.begin + 1)
  const offset = override && override.begin < master.begin ? override.end - override.begin + 1 : 0
  const rule = lines.slice(master.begin - offset + 1, master.end - offset).findIndex((l) => splitProp(l).name === 'RRULE')
  if (rule < 0) return null
  lines.splice(master.begin - offset + 1 + rule + 1, 0, `EXDATE${params}:${value}`)
  return join(lines)
}

export function dragRefusal(ics: string): string | null {
  const lines = unfold(ics)
  if (protectedDates(lines)) return 'This series contains additional dates or exceptions. Review it in the editor.'
  if (lines.some((l) => ['ORGANIZER', 'ATTENDEE'].includes(splitProp(l).name))) return 'This is a meeting. Open it to change its time.'
  if (lines.some((l) => splitProp(l).name === 'RECURRENCE-ID' && /;RANGE=/i.test(splitProp(l).params))) return 'This series can only be changed in the editor'
  return null
}
