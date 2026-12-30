import { escText, fold, join, splitProp, unfold, alarmsIn, duration, serverValueMs, type Reminder } from './icsPatch'
import { isKnownZone, utcToIcs, utcToWall, wallToIcs, wallToUtc } from './tz'

export interface TodoChange {
  summary?: string
  notes?: string
  due?: string
  rrule?: string
  reminder?: number | ''
  done?: boolean
}

export interface NewTodo { uid: string, summary: string, parent?: string }

const PRODID = '-//leoposta//EN'

const stampNow = () => utcToIcs(Date.now())

export function newTodoIcs({ uid, summary, parent }: NewTodo): string {
  const stamp = stampNow()
  return join([
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'BEGIN:VTODO', `UID:${uid}`, `DTSTAMP:${stamp}`, `CREATED:${stamp}`,
    `SUMMARY:${escText(summary)}`, 'STATUS:NEEDS-ACTION', ...(parent ? [`RELATED-TO;RELTYPE=PARENT:${parent.replace(/[\r\n]+/g, '')}`] : []), 'END:VTODO', 'END:VCALENDAR'
  ])
}

interface Block { begin: number, end: number, override: boolean }

function todoBlocks(lines: string[]): Block[] {
  const out: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!/^BEGIN:VTODO$/i.test(lines[i].trim())) continue
    let depth = 0
    let override = false
    let j = i + 1
    for (; j < lines.length; j++) {
      const line = lines[j].trim()
      if (/^END:VTODO$/i.test(line) && depth === 0) break
      if (/^BEGIN:/i.test(line)) depth++
      else if (/^END:/i.test(line)) depth--
      else if (depth === 0 && splitProp(line).name === 'RECURRENCE-ID') override = true
    }
    if (j < lines.length) out.push({ begin: i, end: j, override })
    i = j
  }
  return out
}

const masterBlock = (lines: string[]): Block | null => todoBlocks(lines).find((b) => !b.override) ?? null

function topIndex(lines: string[], block: Block, name: string): number {
  let depth = 0
  for (let i = block.begin + 1; i < block.end; i++) {
    if (/^BEGIN:/i.test(lines[i])) depth++
    else if (/^END:/i.test(lines[i])) depth--
    else if (depth === 0 && splitProp(lines[i]).name === name) return i
  }
  return -1
}

function valueOf(lines: string[], name: string): { params: string, value: string } | null {
  const block = masterBlock(lines)
  const at = block ? topIndex(lines, block, name) : -1
  return at < 0 ? null : splitProp(lines[at])
}

function setProp(lines: string[], name: string, line: string | null) {
  let block = masterBlock(lines)
  if (!block) return
  for (let at = topIndex(lines, block, name); at >= 0; at = topIndex(lines, block, name)) {
    lines.splice(at, 1)
    block = { ...block, end: block.end - 1 }
  }
  if (line === null) return
  let nested = block.begin + 1
  while (nested < block.end && !/^BEGIN:/i.test(lines[nested])) nested++
  lines.splice(nested, 0, line)
}

const zoneOf = (params: string): string | null => /;TZID=("?)([^";:]+)\1/i.exec(params)?.[2].replace(/^\//, '') ?? null

type Prop = { params: string, value: string }

const localWall = (ms: number) => utcToIcs(ms - new Date(ms).getTimezoneOffset() * 60_000).slice(0, -1)

function instantMs(prop: Prop): number | null {
  const zone = zoneOf(prop.params)
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(prop.value.trim())
  if (m && isKnownZone(zone)) return wallToUtc({ y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +m[6] }, zone)
  return serverValueMs(prop.value.trim())
}

function timeLine(name: string, value: string, before: { params: string } | null): string {
  if (value.length === 8) return `${name};VALUE=DATE:${value}`
  const zone = before ? zoneOf(before.params) : null
  const ms = serverValueMs(value)
  if (zone !== null && ms !== null) {
    if (!isKnownZone(zone)) return `${name}${before!.params.replace(/;VALUE=DATE(-TIME)?/i, '')}:${value.endsWith('Z') ? localWall(ms) : value}`
    if (value.endsWith('Z')) return `${name};TZID=${zone}:${wallToIcs(utcToWall(ms, zone))}`
  }
  return `${name}:${value}`
}

function shifted(value: string, byMs: number): string | null {
  const ms = serverValueMs(value)
  if (ms === null) return null
  if (value.length === 8) {
    const d = new Date(ms)
    d.setDate(d.getDate() + Math.round(byMs / 86_400_000))
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  }
  return value.endsWith('Z') ? utcToIcs(ms + byMs) : localWall(ms + byMs)
}

function setDue(lines: string[], due: string) {
  const before = valueOf(lines, 'DUE')
  const start = valueOf(lines, 'DTSTART')
  const repeats = !!valueOf(lines, 'RRULE')
  setProp(lines, 'DUE', due ? timeLine('DUE', due, before ?? start) : null)
  setProp(lines, 'DURATION', null)
  if (!due) {
    setProp(lines, 'RRULE', null)
    return
  }
  if (!start) return
  const sameKind = (start.value.length === 8) === (due.length === 8)
  const startMs = instantMs(start)
  const dueMs = serverValueMs(due)
  if (repeats) {
    const beforeMs = before ? instantMs(before) : null
    const moved = sameKind && startMs !== null && dueMs !== null && beforeMs !== null ? shifted(start.value.length !== 8 && zoneOf(start.params) ? utcToIcs(startMs) : start.value, dueMs - beforeMs) : due
    setProp(lines, 'DTSTART', timeLine('DTSTART', moved ?? due, start))
  } else if (!sameKind || startMs === null || dueMs === null || startMs > dueMs) setProp(lines, 'DTSTART', null)
}

function anchorStart(lines: string[]) {
  const due = valueOf(lines, 'DUE')
  if (due && valueOf(lines, 'RRULE') && !valueOf(lines, 'DTSTART')) setProp(lines, 'DTSTART', `DTSTART${due.params}:${due.value}`)
}

function dropOverrides(lines: string[], drop: (body: string[]) => boolean) {
  for (const block of todoBlocks(lines).filter((b) => b.override).reverse()) {
    if (drop(lines.slice(block.begin + 1, block.end))) lines.splice(block.begin, block.end - block.begin + 1)
  }
}

const isFinished = (body: string[]) => body.some((line) => /^STATUS:(COMPLETED|CANCELLED)$/i.test(line.trim()) || splitProp(line).name === 'COMPLETED')

function setAlarm(lines: string[], offset: number | '') {
  const block = masterBlock(lines)
  if (!block) return
  const added = offset === '' ? [] : ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', `TRIGGER;RELATED=END:${duration(offset)}`, 'END:VALARM']
  lines.splice(block.end, 0, ...added)
  for (const alarm of alarmsIn(lines, block).filter((a) => a.shown).reverse()) lines.splice(alarm.begin, alarm.end - alarm.begin + 1)
}

function setDone(lines: string[], done: boolean) {
  setProp(lines, 'STATUS', done ? 'STATUS:COMPLETED' : 'STATUS:NEEDS-ACTION')
  setProp(lines, 'COMPLETED', done ? `COMPLETED:${stampNow()}` : null)
  setProp(lines, 'PERCENT-COMPLETE', done ? 'PERCENT-COMPLETE:100' : null)
}

function finish(lines: string[]): string {
  const stamp = stampNow()
  const sequence = parseInt(valueOf(lines, 'SEQUENCE')?.value ?? '0', 10) || 0
  setProp(lines, 'DTSTAMP', `DTSTAMP:${stamp}`)
  setProp(lines, 'LAST-MODIFIED', `LAST-MODIFIED:${stamp}`)
  setProp(lines, 'SEQUENCE', `SEQUENCE:${sequence + 1}`)
  return lines.filter((l) => l.trim() !== '').map(fold).join('\r\n') + '\r\n'
}

export function patchTodo(ics: string, change: TodoChange): string | null {
  const lines = unfold(ics)
  if (!masterBlock(lines)) return null
  if (change.summary !== undefined) setProp(lines, 'SUMMARY', `SUMMARY:${escText(change.summary)}`)
  if (change.notes !== undefined) setProp(lines, 'DESCRIPTION', change.notes ? `DESCRIPTION:${escText(change.notes)}` : null)
  if (change.due !== undefined) setDue(lines, change.due)
  if (change.rrule !== undefined) {
    setProp(lines, 'RDATE', null)
    setProp(lines, 'EXRULE', null)
    setProp(lines, 'RRULE', change.rrule ? `RRULE:${change.rrule}` : null)
  }
  if (change.reminder !== undefined) setAlarm(lines, change.reminder)
  if (change.rrule || change.due) anchorStart(lines)
  if (change.done !== undefined) setDone(lines, change.done)
  if (change.done) dropOverrides(lines, (body) => !isFinished(body))
  return finish(lines)
}

interface Times { due: string, start: string }

export function nextDue({ due, start }: Times, next: string): string {
  if (!start) return next
  if (!due) return ''
  const sameKind = (start.length === 8) === (due.length === 8)
  const from = sameKind ? serverValueMs(start) : null
  const to = serverValueMs(sameKind ? due : next)
  const moved = from !== null && to !== null ? shifted(next, to - from) : null
  return moved ?? next
}

function moveAlarms(lines: string[], byMs: number) {
  const block = masterBlock(lines)
  if (!block) return
  for (let i = block.begin + 1; i < block.end; i++) {
    const p = splitProp(lines[i])
    const ms = p.name === 'TRIGGER' && /^\d{8}T\d{6}Z$/.test(p.value.trim()) ? serverValueMs(p.value.trim()) : null
    if (ms !== null) lines[i] = `TRIGGER${p.params}:${utcToIcs(ms + byMs)}`
  }
}

export function advanceTodo(ics: string, anchor: Times, next: string, count?: number): string | null {
  const lines = unfold(ics)
  const from = serverValueMs(anchor.start || anchor.due)
  const to = serverValueMs(next)
  if (!masterBlock(lines) || from === null || to === null) return null
  if (anchor.start) setProp(lines, 'DTSTART', timeLine('DTSTART', next, valueOf(lines, 'DTSTART')))
  if (anchor.due && !valueOf(lines, 'DURATION')) setProp(lines, 'DUE', timeLine('DUE', nextDue(anchor, next), valueOf(lines, 'DUE')))
  anchorStart(lines)
  const rule = valueOf(lines, 'RRULE')?.value
  if (rule && count !== undefined) setProp(lines, 'RRULE', `RRULE:${rule.replace(/(^|;)COUNT=\d{1,9}/i, (_, lead: string) => `${lead}COUNT=${count}`)}`)
  moveAlarms(lines, to - from)
  dropOverrides(lines, (body) => {
    const id = body.map(splitProp).find((p) => p.name === 'RECURRENCE-ID')
    const ms = id ? instantMs(id) : null
    return ms !== null && ms < to
  })
  setDone(lines, false)
  return finish(lines)
}

export function reminderOfTask(task: { start: string, alarms: { offset?: number, fromEnd?: boolean, at?: string }[] }): Reminder {
  if (!task.alarms.length) return ''
  const [alarm] = task.alarms
  return task.alarms.length === 1 && alarm.offset !== undefined && (alarm.fromEnd || !task.start) ? alarm.offset : 'keep'
}
