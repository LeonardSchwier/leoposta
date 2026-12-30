const MAX_TEXT = 40_000
const MAX_FOUND = 3
const DAY = 86_400_000
const SLACK = 2 * 3_600_000
const MAX_AHEAD = 300 * DAY

const MONTHS = new Map(Object.entries({
  januar: 1, 'jänner': 1, january: 1, jan: 1,
  februar: 2, february: 2, feb: 2,
  'märz': 3, march: 3, 'mär': 3, mar: 3,
  april: 4, apr: 4,
  mai: 5, may: 5,
  juni: 6, june: 6, jun: 6,
  juli: 7, july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, october: 10, okt: 10, oct: 10,
  november: 11, nov: 11,
  dezember: 12, december: 12, dez: 12, dec: 12
}))
const ORDINALS = new Set(['st', 'nd', 'rd', 'th'])
const FILLERS = new Set([',', 'um', 'at', 'ab', 'von', 'from', 'den', '|', '-', '–', '—', ':', '·', '(', 'gegen', 'uhrzeit', 'time', 'zeit', 'beginn', 'start'])
const MAX_FILLERS = 5
const RANGE = new Set(['-', '–', '—', 'bis', 'to', 'until', 'till', 'und', 'and'])
const ZONE_OFFSETS = new Map([['utc', 0], ['gmt', 0], ['cet', 1], ['mez', 1], ['cest', 2], ['mesz', 2]])
const SHORT_ZONES = new Set(['ET', 'PT', 'CT', 'MT', 'MSK'])
const REGIONS = new Set(['Eastern', 'Pacific', 'Central', 'Mountain'])
const GERMAN_TIME = new Set(['um', 'gegen', 'ab'])
const AFTER_AM = new Set(['on', 'at', 'and', 'to', 'until', 'till', 'sharp', ...ZONE_OFFSETS.keys()])

const isDigit = (c) => c >= '0' && c <= '9'
const isLetter = (c) => c.toLowerCase() !== c.toUpperCase()

export function tokenize(text) {
  const out = []
  let i = 0
  let spaced = true
  while (i < text.length) {
    const c = text[i]
    if (c === ' ' || c === '\t' || c === '\r' || c === '\u00a0' || c === '\u202f') {
      spaced = true
      i++
      continue
    }
    let j = i + 1
    const kind = isDigit(c) ? isDigit : isLetter(c) ? isLetter : null
    if (kind) while (j < text.length && kind(text[j])) j++
    out.push({ t: text.slice(i, j), at: i, end: j, glued: !spaced })
    spaced = c === '\n'
    i = j
  }
  return out
}

const word = (tok) => (tok ? tok.t.toLowerCase() : '')
const number = (tok, min, max) => (tok && tok.t.length >= min && tok.t.length <= max && isDigit(tok.t[0]) ? Number(tok.t) : null)
const glued = (tok, text) => !!tok && tok.glued && tok.t === text

function monthAt(tok) {
  if (!tok || tok.t[0] === tok.t[0].toLowerCase()) return null
  return MONTHS.get(word(tok)) ?? null
}

function yearAt(tokens, i) {
  let j = i
  if (tokens[j]?.t === ',') j++
  const year = number(tokens[j], 4, 4)
  if (year === null || year < 2000 || year > 2100) return { year: null, next: i }
  return { year, next: j + 1 }
}

function isoDate(tokens, i) {
  const year = number(tokens[i], 4, 4)
  if (year === null || !glued(tokens[i + 1], '-') || !glued(tokens[i + 3], '-')) return null
  const month = tokens[i + 2]?.glued ? number(tokens[i + 2], 2, 2) : null
  const day = tokens[i + 4]?.glued ? number(tokens[i + 4], 2, 2) : null
  return month && day ? { year, month, day, next: i + 5 } : null
}

function numericDate(tokens, i) {
  const day = number(tokens[i], 1, 2)
  if (day === null || !glued(tokens[i + 1], '.') || !tokens[i + 2]?.glued) return null
  const month = number(tokens[i + 2], 1, 2)
  if (month === null || !glued(tokens[i + 3], '.')) return null
  const year = tokens[i + 4]?.glued ? number(tokens[i + 4], 4, 4) : null
  if (year !== null) return { year, month, day, next: i + 5 }
  return tokens[i + 4]?.glued && isDigit(tokens[i + 4].t[0]) ? null : { year: null, month, day, next: i + 4 }
}

function dayMonth(tokens, i) {
  const day = number(tokens[i], 1, 2)
  if (day === null) return null
  let j = i + 1
  if (tokens[j]?.glued && (tokens[j].t === '.' || ORDINALS.has(word(tokens[j])))) j++
  if (word(tokens[j]) === 'of') j++
  const month = monthAt(tokens[j])
  if (!month) return null
  j++
  if (glued(tokens[j], '.')) j++
  const { year, next } = yearAt(tokens, j)
  return { year, month, day, next }
}

function monthDay(tokens, i) {
  const month = monthAt(tokens[i])
  if (!month) return null
  let j = i + 1
  if (glued(tokens[j], '.')) j++
  const day = number(tokens[j], 1, 2)
  if (day === null) return null
  j++
  if (tokens[j]?.glued && ORDINALS.has(word(tokens[j]))) j++
  if (glued(tokens[j], ':') || (glued(tokens[j], '.') && tokens[j + 1]?.glued)) return null
  const { year, next } = yearAt(tokens, j)
  return { year, month, day, next }
}

function dateAt(tokens, i) {
  const before = tokens[i - 1]
  if (tokens[i].glued && before && (before.t === '.' || before.t === '/' || before.t === '-' || before.t === ':')) return null
  return isoDate(tokens, i) || numericDate(tokens, i) || dayMonth(tokens, i) || monthDay(tokens, i)
}

function englishAm(tokens, i, german) {
  const tok = tokens[i]
  if (tok.glued || tok.t === 'AM') return true
  if (german) return false
  const next = tokens[i + 1]
  if (!next || AFTER_AM.has(word(next))) return true
  return !isLetter(next.t[0]) && !isDigit(next.t[0])
}

function meridiemAt(tokens, i, hour, german) {
  const w = word(tokens[i])
  if (w === 'am') return hour >= 1 && hour <= 12 && englishAm(tokens, i, german) ? { meridiem: w, next: i + 1 } : null
  if (w === 'pm') return { meridiem: w, next: i + 1 }
  if ((w === 'a' || w === 'p') && glued(tokens[i + 1], '.') && word(tokens[i + 2]) === 'm') {
    return { meridiem: `${w}m`, next: glued(tokens[i + 3], '.') ? i + 4 : i + 3 }
  }
  return null
}

function clockAt(tokens, i, german) {
  const hour = number(tokens[i], 1, 2)
  if (hour === null) return null
  let minute = 0
  let next = i + 1
  let marked = false
  const separator = tokens[next]?.glued ? tokens[next].t : ''
  if ((separator === ':' || separator === '.') && tokens[next + 1]?.glued && number(tokens[next + 1], 2, 2) !== null) {
    minute = number(tokens[next + 1], 2, 2)
    marked = separator === ':'
    next += 2
  }
  const meridiem = meridiemAt(tokens, next, hour, german)
  if (meridiem) return { hour, minute, meridiem: meridiem.meridiem, marked: true, next: meridiem.next }
  if (word(tokens[next]) === 'uhr' || (word(tokens[next]) === 'h' && tokens[next].glued)) return { hour, minute, meridiem: '', marked: true, next: next + 1 }
  return { hour, minute, meridiem: '', marked, next }
}

function hour24(clock) {
  if (clock.minute > 59) return null
  if (!clock.meridiem) return clock.hour <= 23 ? clock.hour : null
  if (clock.hour < 1 || clock.hour > 12) return null
  return (clock.hour % 12) + (clock.meridiem === 'pm' ? 12 : 0)
}

const signAt = (tok) => (tok?.t === '+' ? 1 : tok?.t === '-' ? -1 : 0)
const digitsAfter = (tok) => !!tok && tok.glued && isDigit(tok.t[0])

function shiftAt(tokens, i) {
  const raw = tokens[i].t
  if (raw.length === 4) return Number(raw.slice(0, 2)) + Number(raw.slice(2)) / 60
  const minutes = glued(tokens[i + 1], ':') && digitsAfter(tokens[i + 2]) ? number(tokens[i + 2], 2, 2) : 0
  if (raw.length > 2 || minutes === null || minutes > 59) return null
  return Number(raw) + minutes / 60
}

function otherZone(tokens, i) {
  const t = tokens[i].t
  if (t.length >= 2 && t.length <= 5 && isLetter(t[0]) && t === t.toUpperCase()) return SHORT_ZONES.has(t) || (t.length > 2 && t.endsWith('T'))
  if (t[0] === t[0].toLowerCase()) return false
  return REGIONS.has(t) || word(tokens[i + 1]) === 'time'
}

function numericZone(tokens, i) {
  if (!signAt(tokens[i]) || !digitsAfter(tokens[i + 1])) return false
  return tokens[i].t === '+' || tokens[i + 1].t.length === 4 || (glued(tokens[i + 2], ':') && digitsAfter(tokens[i + 3]))
}

function zoneAt(tokens, i) {
  const bracket = tokens[i]?.t === '(' || tokens[i]?.t === '['
  const j = bracket ? i + 1 : i
  const tok = tokens[j]
  if (!tok) return { offset: null }
  if (numericZone(tokens, j)) return { foreign: true }
  if (tok.t === 'Z' && tok.glued) return { offset: 0 }
  const base = ZONE_OFFSETS.get(word(tok))
  if (base === undefined) return otherZone(tokens, j) ? { foreign: true } : { offset: null }
  const sign = signAt(tokens[j + 1])
  if (!sign || !digitsAfter(tokens[j + 2])) return { offset: base }
  const shift = shiftAt(tokens, j + 2)
  return base === 0 && shift !== null && shift <= 14 ? { offset: sign * shift } : { foreign: true }
}

function timeAt(tokens, i) {
  let j = i
  let lines = 0
  let german = false
  for (let skipped = 0; skipped <= MAX_FILLERS && tokens[j]; skipped++, j++) {
    if (tokens[j].t === '\n') {
      if (++lines > 1) return null
    } else if (!FILLERS.has(word(tokens[j]))) break
    else german ||= GERMAN_TIME.has(word(tokens[j]))
  }
  const from = clockAt(tokens, j, german)
  if (!from) return null
  let to = null
  let next = from.next
  const separator = tokens[next]
  const detachedMinus = separator?.t === '-' && !separator.glued
  if (detachedMinus && numericZone(tokens, next)) return null
  if (RANGE.has(word(separator))) {
    const second = clockAt(tokens, next + 1, german)
    if (second?.marked) {
      to = second
      next = second.next
    }
  }
  if (!from.marked && !to) return null
  if (to && !from.marked && to.meridiem) from.meridiem = from.hour <= to.hour % 12 || from.hour === 12 ? to.meridiem : 'am'
  const start = hour24(from)
  const end = to ? hour24(to) : null
  if (start === null) return null
  const zone = zoneAt(tokens, next)
  if (zone.foreign) return null
  return { start: start * 60 + from.minute, end: end === null ? null : end * 60 + to.minute, offset: zone.offset }
}

export function realDate(year, month, day) {
  const ms = Date.UTC(year, month - 1, day)
  const d = new Date(ms)
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? ms : null
}

function dayOf(date, sent) {
  if (date.year !== null) return realDate(date.year, date.month, date.day)
  const year = sent.getUTCFullYear()
  const floor = Date.UTC(year, sent.getUTCMonth(), sent.getUTCDate())
  for (const y of [year, year + 1]) {
    const ms = realDate(y, date.month, date.day)
    if (ms !== null && ms >= floor) return ms - floor <= MAX_AHEAD ? ms : null
  }
  return null
}

const two = (n) => String(n).padStart(2, '0')

export function stampOf(ms, { utc = false, allDay = false } = {}) {
  const d = new Date(ms)
  const date = `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`
  if (allDay) return date
  return `${date}T${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}${utc ? 'Z' : ''}`
}

function eventOf(day, time, sent) {
  const zoned = time.offset !== null
  const shift = (zoned ? time.offset : 0) * 3_600_000
  const start = day + time.start * 60_000 - shift
  if (start <= sent.getTime() + SLACK) return null
  let end = time.end === null ? null : day + time.end * 60_000 - shift
  if (end !== null && end <= start) end += DAY
  return { start: stampOf(start, { utc: zoned }), end: end === null ? '' : stampOf(end, { utc: zoned }) }
}

const bare = (line) => {
  let at = 0
  const trimmed = line.trim()
  while (trimmed[at] === '*') at++
  return trimmed.slice(at).toLowerCase()
}

function quoteStarts(lines, i) {
  const trimmed = lines[i].trim()
  if (trimmed === '--' || trimmed.startsWith('-----')) return true
  if (trimmed.length >= 8 && trimmed.split('_').join('') === '') return true
  const lower = bare(lines[i])
  if (lower.endsWith(':') && ((lower.startsWith('on ') && lower.includes(' wrote')) || (lower.startsWith('am ') && lower.includes(' schrieb')))) return true
  if (!lower.startsWith('von:') && !lower.startsWith('from:')) return false
  return lines.slice(i + 1, i + 5).some((l) => ['gesendet:', 'sent:', 'datum:', 'date:'].some((h) => bare(l).startsWith(h)))
}

function ownWords(text) {
  const lines = String(text || '').slice(0, MAX_TEXT).split('\n')
  const out = []
  for (let i = 0; i < lines.length && !quoteStarts(lines, i); i++) {
    out.push(lines[i].trim().startsWith('>') ? '' : lines[i])
  }
  return out.join('\n')
}

function lineAround(text, from, to) {
  const start = text.lastIndexOf('\n', from) + 1
  const newline = text.indexOf('\n', to)
  const end = newline < 0 ? text.length : newline
  return text.slice(Math.max(start, from - 80), Math.min(end, from + 80)).trim()
}

export function datesInText(text, messageDate) {
  const sent = new Date(messageDate)
  if (Number.isNaN(sent.getTime())) return []
  const own = ownWords(text)
  const tokens = tokenize(own)
  const found = []
  const seen = new Set()
  for (let i = 0; i < tokens.length && found.length < MAX_FOUND; i++) {
    const date = dateAt(tokens, i)
    if (!date) continue
    const time = timeAt(tokens, date.next)
    const day = time ? dayOf(date, sent) : null
    const event = day === null ? null : eventOf(day, time, sent)
    if (event && !seen.has(event.start)) {
      seen.add(event.start)
      found.push({ ...event, context: lineAround(own, tokens[i].at, tokens[date.next - 1].end) })
    }
    i = date.next - 1
  }
  return found
}
