import net from 'node:net'
import { fetchPublic } from './publicFetch.js'
import { expandForRange, parseEvents, blocks, unfoldLines, unescapeText, parseProperty } from './ics.js'
import { trimEndChar } from './trim.js'

export const MAX_BYTES = 2_000_000
export const MAX_EVENTS = 5000
export const MAX_SUBSCRIPTIONS = 10
export const MAX_OCCURRENCES = 2000
export const REFRESH_MS = 3_600_000
export const RETRY_MS = 60_000
const MAX_RULE = 1000
const EXPAND_MS = 1500
const FETCH_MS = 10_000

const NOT_PUBLIC = 'Only https and webcal addresses of public servers are accepted.'

export class SubscriptionError extends Error {}

export function normalizeUrl(input) {
  const text = String(input ?? '').trim().replace(/^webcals?:/i, 'https:')
  if (!text || text.length > 2000) throw new SubscriptionError('Enter the address of a calendar.')
  let url
  try { url = new URL(text) } catch { throw new SubscriptionError('This is not a calendar address.') }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const local = !host.includes('.') || /(^|\.)localhost\.?$/i.test(host)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || net.isIP(host) || local) throw new SubscriptionError(NOT_PUBLIC)
  url.hash = ''
  return url.href
}

export function cleanName(name) {
  return String(name ?? '').replace(/\p{Cc}+/gu, ' ').trim().slice(0, 80)
}

async function testStackFetch(url, { base, maxBytes, deadline }) {
  const target = new URL(url)
  const stack = new URL(base)
  stack.pathname = `${trimEndChar(stack.pathname, '/')}/${target.host}${target.pathname}`
  stack.search = target.search
  const res = await fetch(stack, { signal: deadline, redirect: 'error' })
  const body = Buffer.from(await res.arrayBuffer())
  if (body.length > maxBytes) throw new Error('The answer is too large')
  return { status: res.status, body }
}

function reason(err) {
  if (err?.code === 'ENOTPUBLIC') return 'This address points into a local or private network, so it is not fetched.'
  if (/^Only https/.test(err?.message)) return 'The calendar server redirects to an address that is not fetched.'
  if (err?.message === 'The answer is too large') return 'The calendar is larger than 2 MB.'
  return 'The calendar server cannot be reached.'
}

function checkEnvelope(lines) {
  const stack = []
  let started = false
  const invalid = () => { throw new SubscriptionError('The address does not hold a calendar.') }
  for (const raw of lines) {
    const line = raw.replace(/^\uFEFF/, '')
    if (!line.trim()) continue
    if (!stack.length) {
      if (started || !/^BEGIN:VCALENDAR\s*$/i.test(line)) invalid()
      started = true
      stack.push('VCALENDAR')
    } else if (/^BEGIN:/i.test(line)) {
      const component = line.slice(6).trim().toUpperCase()
      if (!/^[A-Z0-9-]+$/.test(component) || component === 'VCALENDAR' || stack.length >= 64) invalid()
      if (component === 'VEVENT' && stack.length !== 1) invalid()
      stack.push(component)
    } else if (/^END:/i.test(line)) {
      if (stack.pop() !== line.slice(4).trim().toUpperCase()) invalid()
    }
  }
  if (!started || stack.length) invalid()
}

export function checkCalendar(text) {
  const lines = unfoldLines(text)
  checkEnvelope(lines)
  if (blocks(lines, 'VEVENT').length > MAX_EVENTS) throw new SubscriptionError(`The calendar has more than ${MAX_EVENTS} events.`)
  if (parseEvents(text).some((ev) => ev.rrule?.length > MAX_RULE)) throw new SubscriptionError('The calendar has a repeat rule that is too long.')
  return text
}

export async function downloadCalendar(url, { override = process.env.LEOPOSTA_CALENDAR_SUBSCRIBE_URL, fetcher } = {}) {
  const get = fetcher || (override ? (target, options) => testStackFetch(target, { ...options, base: override }) : fetchPublic)
  let answer
  try {
    answer = await get(url, { maxBytes: MAX_BYTES, deadline: AbortSignal.timeout(FETCH_MS) })
  } catch (err) {
    throw new SubscriptionError(reason(err))
  }
  if (answer.status !== 200) throw new SubscriptionError(`The calendar server answered ${Number(answer.status)}.`)
  return checkCalendar(answer.body.toString('utf8'))
}

export function calendarName(ics) {
  for (const line of unfoldLines(ics)) {
    if (/^BEGIN:VEVENT/i.test(line)) break
    const prop = /^X-WR-CALNAME[;:]/i.test(line) ? parseProperty(line) : null
    if (prop) return cleanName(unescapeText(prop.value))
  }
  return ''
}

const cut = (value, length) => String(value || '').slice(0, length)

export function subscribedEvents(ics, startMs, endMs) {
  const limit = { max: MAX_OCCURRENCES, until: Date.now() + EXPAND_MS }
  const found = expandForRange(ics, startMs, endMs, limit)
  const truncated = found.length >= limit.max || Date.now() > limit.until
  const events = found.map((ev, i) => ({
    uid: cut(ev.uid, 200) || `event-${i}`,
    summary: cut(ev.summary, 500),
    location: cut(ev.location, 500),
    description: cut(ev.description, 2000),
    start: ev.start,
    end: ev.end,
    allDay: ev.allDay,
    recurring: ev.recurring,
    ...(ev.recurrenceId ? { recurrenceId: ev.recurrenceId } : {}),
    ...(ev.meeting ? { meeting: ev.meeting } : {})
  }))
  return { events, truncated }
}

export function createSubscriptionCache({ download = downloadCalendar, now = Date.now } = {}) {
  const entries = new Map()

  function refresh(entry, url) {
    entry.pending ??= download(url).then(
      (ics) => { Object.assign(entry, { ics, error: '', nextAt: now() + REFRESH_MS }) },
      (err) => {
        if (!(err instanceof SubscriptionError)) console.error('[subscriptions] refresh failed:', err?.message)
        Object.assign(entry, { error: err instanceof SubscriptionError ? err.message : 'The calendar cannot be read.', nextAt: now() + RETRY_MS })
      }
    ).finally(() => { entry.pending = null })
    return entry.pending
  }

  return {
    prime(id, ics) { entries.set(id, { ics, error: '', nextAt: now() + REFRESH_MS }) },
    drop(id) { entries.delete(id) },
    async read({ id, url }) {
      const entry = entries.get(id) ?? {}
      entries.set(id, entry)
      if (entry.nextAt === undefined || now() >= entry.nextAt) await refresh(entry, url)
      if (entry.ics === undefined) throw new SubscriptionError(entry.error)
      return { ics: entry.ics, warning: entry.error }
    }
  }
}
