import {
  unfoldLines, parseProperty, blocks, parseDateValue, formatForClient, unescapeText, readAlarm, occurrenceStarts
} from './ics.js'

export const MAX_TASKS = 5000
export const MAX_TASK_ICS = 500_000
const MAX_ALARMS = 5
const MAX_EXDATES = 1000
const DAY = 86_400_000
const SUPPORTED = /^(?:[^;]*;)*FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;|$)/i

function masterOf(lines) {
  return blocks(lines, 'VTODO').find((b) => !b.some((line) => /^RECURRENCE-ID[;:]/i.test(line))) ?? null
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

function nextAfter(anchor, rrule, exdates) {
  const interval = Math.min(999, Math.max(1, Number(/INTERVAL=(\d{1,4})/i.exec(rrule)?.[1]) || 1))
  const current = formatForClient(anchor)
  const from = Date.UTC(anchor.y, anchor.mo - 1, anchor.d)
  const years = /FREQ=(MONTHLY|YEARLY)/i.test(rrule) ? 9 : 1
  const starts = occurrenceStarts({ dtstart: anchor, rrule, exdates }, from + years * 366 * DAY * interval, Date.now() + 100)
  return starts.map(formatForClient).find((v) => v > current) ?? null
}

export function parseTodo(ics) {
  const block = masterOf(unfoldLines(ics))
  if (!block) return null
  const p = readBody(block.slice(1, -1))
  const time = (prop) => (prop ? parseDateValue(prop.value, prop.params) : null)
  const due = time(p.DUE)
  const start = time(p.DTSTART)
  const rrule = p.RRULE?.value.trim() || ''
  const status = p.STATUS?.value.trim().toUpperCase() || ''
  const anchor = due ?? start
  const repeats = rrule && anchor && SUPPORTED.test(rrule)
  return {
    uid: p.UID?.value.trim() || '',
    summary: unescapeText(p.SUMMARY?.value),
    notes: unescapeText(p.DESCRIPTION?.value),
    due: formatForClient(due),
    start: formatForClient(start),
    done: status === 'COMPLETED' || status === 'CANCELLED' || !!p.COMPLETED,
    completed: formatForClient(time(p.COMPLETED)),
    created: formatForClient(time(p.CREATED)),
    parent: p.parent,
    rrule,
    ...(repeats ? { next: nextAfter(anchor, rrule, p.exdates) } : {}),
    alarms: p.alarms
  }
}

const lastName = (href) => {
  const seg = String(href).split('/').filter(Boolean).pop() || ''
  try { return decodeURIComponent(seg) } catch { return seg }
}

export function readTasks(objects) {
  const tasks = []
  let skipped = 0
  for (const o of objects) {
    if (o.ics.length > MAX_TASK_ICS || tasks.length >= MAX_TASKS) { skipped++; continue }
    const todo = parseTodo(o.ics)
    if (todo) tasks.push({ ...todo, uid: todo.uid || lastName(o.href).replace(/\.ics$/i, ''), href: o.href, etag: o.etag, ics: o.ics })
  }
  return { tasks, skipped }
}
