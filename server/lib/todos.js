import {
  unfoldLines, parseProperty, blocks, parseDateValue, formatForClient, unescapeText, escapeText, readAlarm, occurrenceStarts, durationParts, endParts
} from './ics.js'

export const MAX_TASKS = 5000
export const MAX_TASK_ICS = 500_000
export const READ_BUDGET_MS = 5000
const RULE_BUDGET_MS = 100
const MAX_ALARMS = 5
const MAX_EXDATES = 1000
const DAY = 86_400_000

const DAYS = /^(SU|MO|TU|WE|TH|FR|SA)(,(SU|MO|TU|WE|TH|FR|SA))*$/
const ORDINAL_DAYS = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/
const numbersUpTo = (max) => (value) => value.split(',').every((v) => /^[+-]?\d{1,3}$/.test(v) && Number(v) !== 0 && Math.abs(Number(v)) <= max)
const ordinalDays = (value) => value.split(',').every((v) => ORDINAL_DAYS.test(v))
const monthly = { BYDAY: ordinalDays, BYMONTHDAY: numbersUpTo(31), BYMONTH: numbersUpTo(12), BYSETPOS: numbersUpTo(366) }
const HONOURED = {
  DAILY: {},
  WEEKLY: { BYDAY: (v) => DAYS.test(v), BYMONTH: numbersUpTo(12), BYSETPOS: numbersUpTo(7) },
  MONTHLY: monthly,
  YEARLY: monthly
}
const COMMON = {
  FREQ: () => true,
  INTERVAL: (v) => /^\d{1,3}$/.test(v) && Number(v) > 0,
  COUNT: (v) => /^\d{1,6}$/.test(v) && Number(v) > 0,
  UNTIL: (v) => parseDateValue(v) !== null,
  WKST: (v) => /^(SU|MO|TU|WE|TH|FR|SA)$/.test(v)
}

function readRule(rrule) {
  const parts = {}
  for (const part of rrule.toUpperCase().split(';').filter(Boolean)) {
    const at = part.indexOf('=')
    const name = part.slice(0, at)
    if (at < 1 || Object.hasOwn(parts, name)) return null
    parts[name] = part.slice(at + 1)
  }
  if (!Object.hasOwn(HONOURED, parts.FREQ)) return null
  const allowed = { ...COMMON, ...HONOURED[parts.FREQ] }
  if (!Object.entries(parts).every(([name, value]) => Object.hasOwn(allowed, name) && allowed[name](value))) return null
  const weekMatters = parts.FREQ === 'WEEKLY' && parts.BYDAY && (Number(parts.INTERVAL || 1) > 1 || parts.BYSETPOS)
  return weekMatters && parts.WKST && parts.WKST !== 'MO' ? null : parts
}

function componentsOf(lines) {
  const all = blocks(lines, 'VTODO')
  const isOverride = (b) => b.some((line) => /^RECURRENCE-ID[;:]/i.test(line))
  return { master: all.find((b) => !isOverride(b)) ?? null, overrides: all.filter(isOverride) }
}

function readBody(body) {
  const props = { exdates: [], alarms: [], parent: '' }
  let depth = 0
  let alarm = null
  for (const line of body) {
    if (/^BEGIN:/i.test(line)) {
      if (depth === 0 && /^BEGIN:VALARM$/i.test(line.trim())) alarm = {}
      depth++
    } else if (/^END:/i.test(line)) {
      depth--
      const read = depth === 0 && alarm ? readAlarm(alarm) : null
      if (read && props.alarms.length < MAX_ALARMS) props.alarms.push(read)
      if (depth === 0) alarm = null
    } else {
      const p = parseProperty(line)
      if (!p) continue
      if (depth === 1 && alarm && (p.name === 'ACTION' || p.name === 'TRIGGER')) alarm[p.name] = p
      if (depth > 0) continue
      if (p.name === 'RELATED-TO') {
        if ((p.params.RELTYPE || 'PARENT').toUpperCase() === 'PARENT') props.parent = p.value.trim()
      } else if (p.name === 'EXDATE') {
        for (const v of p.value.split(',')) {
          const d = parseDateValue(v, p.params)
          if (d && props.exdates.length < MAX_EXDATES) props.exdates.push(d)
        }
      } else props[p.name] = p
    }
  }
  return props
}

const time = (prop) => (prop ? parseDateValue(prop.value, prop.params) : null)

const isDone = (p) => ['COMPLETED', 'CANCELLED'].includes(p.STATUS?.value.trim().toUpperCase()) || !!p.COMPLETED

function readOverrides(overrides) {
  const done = new Set()
  const changed = new Set()
  for (const block of overrides) {
    const p = readBody(block.slice(1, -1))
    const id = formatForClient(time(p['RECURRENCE-ID']))
    if (!id || p['RECURRENCE-ID'].params.RANGE) return null
    ;(isDone(p) ? done : changed).add(id)
  }
  return { done, changed }
}

function nextAfter(anchor, p, overrides, until) {
  const rule = p.RDATE || p.EXRULE ? null : readRule(p.RRULE.value.trim())
  const exceptions = readOverrides(overrides)
  if (!rule || !exceptions || Date.now() > until) return {}
  const years = rule.FREQ === 'MONTHLY' || rule.FREQ === 'YEARLY' ? 9 : 1
  const end = Date.UTC(anchor.y, anchor.mo - 1, anchor.d) + years * 366 * DAY * Number(rule.INTERVAL || 1)
  const expand = (exdates, info) => occurrenceStarts({ dtstart: anchor, rrule: p.RRULE.value.trim(), exdates }, end, Math.min(until, Date.now() + RULE_BUDGET_MS), info).map(formatForClient)
  const current = formatForClient(anchor)
  const info = {}
  const next = expand(p.exdates, info).find((v) => v > current && !exceptions.done.has(v))
  if (next === undefined) return info.ended ? { next: null } : {}
  if (exceptions.changed.has(next)) return {}
  if (!rule.COUNT) return { next }
  const all = expand([], {})
  const at = all.indexOf(next)
  return all[0] === current && at > 0 ? { next, nextCount: Number(rule.COUNT) - at } : {}
}

function durationDue(start, duration) {
  if (!start || !duration) return null
  const parts = durationParts(duration.value)
  if (!parts || (start.allDay && parts.elapsed)) return null
  const { days, elapsed } = parts
  const total = days * DAY + elapsed
  if (!Number.isSafeInteger(total) || total <= 0) return null
  const date = new Date(Date.UTC(start.y, start.mo - 1, start.d + days))
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) return null
  const shifted = { ...start, y: date.getUTCFullYear(), mo: date.getUTCMonth() + 1, d: date.getUTCDate() }
  const end = endParts(shifted, elapsed)
  return end.y <= 9999 ? end : null
}

export function parseTodo(ics, until = Date.now() + RULE_BUDGET_MS) {
  const { master, overrides } = componentsOf(unfoldLines(ics))
  if (!master) return null
  const p = readBody(master.slice(1, -1))
  const start = time(p.DTSTART)
  const due = p.DUE ? time(p.DUE) : durationDue(start, p.DURATION)
  const rrule = p.RRULE?.value.trim() || ''
  const anchor = start ?? due
  const repeat = !rrule ? {} : anchor ? nextAfter(anchor, p, overrides, until) : { next: null }
  return {
    uid: p.UID?.value.trim() || '',
    summary: unescapeText(p.SUMMARY?.value),
    notes: unescapeText(p.DESCRIPTION?.value),
    due: formatForClient(due),
    start: formatForClient(start),
    done: isDone(p),
    completed: formatForClient(time(p.COMPLETED)),
    created: formatForClient(time(p.CREATED)),
    parent: p.parent,
    rrule,
    ...repeat,
    alarms: p.alarms
  }
}

const lastName = (href) => {
  const seg = String(href).split('/').filter(Boolean).pop() || ''
  try { return decodeURIComponent(seg) } catch { return seg }
}

const uidFromName = (href) => escapeText(lastName(href).replace(/\.ics$/i, '').replace(/\p{Cc}/gu, ''))

export function readTasks(objects, now = Date.now) {
  const tasks = []
  let skipped = 0
  const deadline = now() + READ_BUDGET_MS
  for (const o of objects) {
    const late = now() > deadline
    if (late || o.ics.length > MAX_TASK_ICS || tasks.length >= MAX_TASKS) { skipped++; continue }
    const todo = parseTodo(o.ics, Math.min(deadline, Date.now() + RULE_BUDGET_MS))
    if (todo) tasks.push({ ...todo, uid: todo.uid || uidFromName(o.href), href: o.href, etag: o.etag, ics: o.ics })
  }
  return { tasks, skipped }
}

const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const taskListBody = (name) => `<?xml version="1.0" encoding="utf-8"?>
<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop>
<d:displayname>${xmlText(name)}</d:displayname>
<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
</d:prop></d:set></c:mkcalendar>`
