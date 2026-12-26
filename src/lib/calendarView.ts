export interface CalEventLike {
  start: string
  end?: string
  allDay?: boolean
}

function pad(n: number): string { return String(n).padStart(2, '0') }

export function fmtISODate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function icsToDate(v: string | undefined): Date | null {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2}):?(\d{2})?(Z)?)?$/.exec(String(v || '').trim())
  if (!m) return null
  const [y, mo, d] = [+m[1], +m[2] - 1, +m[3]]
  if (!m[4]) return new Date(y, mo, d)
  const [h, mi, s] = [+m[4], +m[5], +(m[6] || 0)]
  return m[7] ? new Date(Date.UTC(y, mo, d, h, mi, s)) : new Date(y, mo, d, h, mi, s)
}

export function isAllDay(ev: CalEventLike): boolean {
  if (typeof ev.allDay === 'boolean') return ev.allDay
  return /^\d{8}$/.test(String(ev.start || '').replace(/-/g, ''))
}

export function eventRange(ev: CalEventLike): { start: Date, end: Date } | null {
  const start = icsToDate(ev.start)
  if (!start) return null
  let end = icsToDate(ev.end)
  if (!end || end < start) end = isAllDay(ev) ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) : start
  return { start, end }
}

export function eventOnDay(ev: CalEventLike, dateStr: string): boolean {
  const r = eventRange(ev)
  if (!r) return false
  const [y, mo, d] = dateStr.split('-').map(Number)
  const dayStart = new Date(y, mo - 1, d)
  const dayEnd = new Date(y, mo - 1, d + 1)
  if (r.end.getTime() === r.start.getTime()) return r.start >= dayStart && r.start < dayEnd
  return r.start < dayEnd && r.end > dayStart
}

export function timeLabel(ev: CalEventLike): string {
  if (isAllDay(ev)) return ''
  const d = icsToDate(ev.start)
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : ''
}

export function icsToLocalParts(v: string | undefined): { date: string, time: string } {
  const d = icsToDate(v)
  if (!d) return { date: '', time: '' }
  const allDay = /^\d{8}$/.test(String(v || '').replace(/-/g, ''))
  return { date: fmtISODate(d), time: allDay ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}` }
}

export function localToIcsUtc(date: string, time: string): string {
  const [y, mo, d] = date.split('-').map(Number)
  const [h, mi] = (time || '00:00').split(':').map(Number)
  const t = new Date(y, mo - 1, d, h || 0, mi || 0, 0)
  return `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}00Z`
}

export function dateToIcsDate(date: string, plusDays = 0): string {
  const [y, mo, d] = date.split('-').map(Number)
  const t = new Date(y, mo - 1, d + plusDays)
  return `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}`
}

export function weekDays(d: Date): Date[] {
  const offset = (d.getDay() + 6) % 7
  return Array.from({ length: 7 }, (_, i) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset + i))
}

export function monthGrid(viewDate: Date): { dateStr: string, inMonth: boolean, date: Date }[] {
  const first = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1)
  const offset = (first.getDay() + 6) % 7
  const cells = []
  for (let i = 0; i < 42; i++) {
    const d = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1 - offset + i)
    cells.push({ dateStr: fmtISODate(d), inMonth: d.getMonth() === viewDate.getMonth(), date: d })
  }
  return cells
}

export interface YearCell { dateStr: string, weekday: number, date: Date }

export function yearGrid(year: number): (YearCell | null)[][] {
  return Array.from({ length: 31 }, (_, day) => Array.from({ length: 12 }, (_, month) => {
    const d = new Date(year, month, day + 1)
    return d.getMonth() === month ? { dateStr: fmtISODate(d), weekday: d.getDay(), date: d } : null
  }))
}

export interface YearBar<T> { ev: T, month: number, startDay: number, endDay: number, lane: number, lanes: number }

const MAX_BAR_LANES = 3

export function yearBars<T extends CalEventLike>(events: T[], year: number): YearBar<T>[] {
  const segments: { ev: T, month: number, startDay: number, endDay: number, order: number }[] = []
  events.forEach((ev, order) => {
    if (!isAllDay(ev)) return
    const r = eventRange(ev)
    if (!r) return
    const first = new Date(r.start.getFullYear(), r.start.getMonth(), r.start.getDate())
    const last = new Date(r.end.getFullYear(), r.end.getMonth(), r.end.getDate() - 1)
    if (last <= first) return
    const from = first < new Date(year, 0, 1) ? new Date(year, 0, 1) : first
    const to = last > new Date(year, 11, 31) ? new Date(year, 11, 31) : last
    if (to < from) return
    for (let m = from.getMonth(); m <= to.getMonth(); m++) {
      const startDay = m === from.getMonth() ? from.getDate() : 1
      const endDay = m === to.getMonth() ? to.getDate() : new Date(year, m + 1, 0).getDate()
      segments.push({ ev, month: m, startDay, endDay, order })
    }
  })
  segments.sort((a, b) => a.month - b.month || a.startDay - b.startDay || a.order - b.order)
  const out: YearBar<T>[] = []
  let month = -1
  let laneEnds: number[] = []
  let monthStart = 0
  const close = () => {
    for (let i = monthStart; i < out.length; i++) out[i].lanes = laneEnds.length
  }
  for (const s of segments) {
    if (s.month !== month) { close(); month = s.month; laneEnds = []; monthStart = out.length }
    let lane = laneEnds.findIndex((end) => end < s.startDay)
    if (lane < 0) {
      if (laneEnds.length >= MAX_BAR_LANES) continue
      lane = laneEnds.length
      laneEnds.push(s.endDay)
    } else laneEnds[lane] = s.endDay
    out.push({ ev: s.ev, month: s.month, startDay: s.startDay, endDay: s.endDay, lane, lanes: 0 })
  }
  close()
  return out
}

export interface TimedBlock<T> { ev: T, top: number, height: number, lane: number, lanes: number }

export const MIN_BLOCK_MINUTES = 30

export function timedBlocks<T extends CalEventLike>(events: T[], dateStr: string): TimedBlock<T>[] {
  const spans = events.flatMap((ev) => {
    const r = isAllDay(ev) ? null : eventRange(ev)
    if (!r || !eventOnDay(ev, dateStr)) return []
    const minutes = (d: Date) => d.getHours() * 60 + d.getMinutes()
    const from = fmtISODate(r.start) < dateStr ? 0 : minutes(r.start)
    const to = fmtISODate(r.end) > dateStr ? 1440 : Math.max(from, minutes(r.end))
    const top = Math.min(from, 1440 - MIN_BLOCK_MINUTES)
    return [{ ev, top, height: Math.max(to - top, MIN_BLOCK_MINUTES) }]
  }).sort((a, b) => a.top - b.top || b.height - a.height)
  const out: TimedBlock<T>[] = []
  let clusterStart = 0
  let clusterEnd = 0
  let laneEnds: number[] = []
  const close = () => { for (let i = clusterStart; i < out.length; i++) out[i].lanes = laneEnds.length }
  for (const s of spans) {
    if (s.top >= clusterEnd) { close(); clusterStart = out.length; laneEnds = [] }
    let lane = laneEnds.findIndex((end) => end <= s.top)
    if (lane < 0) lane = laneEnds.length
    laneEnds[lane] = s.top + s.height
    clusterEnd = Math.max(clusterEnd, s.top + s.height)
    out.push({ ...s, lane, lanes: 1 })
  }
  close()
  return out
}

export const AGENDA_DAYS = 30

export function agendaDays<T extends CalEventLike>(events: T[], from: Date): { date: Date, dateStr: string, events: T[] }[] {
  return Array.from({ length: AGENDA_DAYS }, (_, i) => {
    const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i)
    const dateStr = fmtISODate(date)
    const onDay = events.filter((ev) => eventOnDay(ev, dateStr))
      .sort((a, b) => Number(isAllDay(b)) - Number(isAllDay(a)) || (eventRange(a)?.start.getTime() ?? 0) - (eventRange(b)?.start.getTime() ?? 0))
    return { date, dateStr, events: onDay }
  }).filter((d) => d.events.length > 0)
}
