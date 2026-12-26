import { Parser } from 'htmlparser2'
import { realDate, stampOf } from './mailDates.js'

const MAX_HTML = 1_000_000
const MAX_JSON = 100_000
const MAX_SCRIPTS = 20
const MAX_ITEMS = 200
const MAX_PROPS = 100
const MAX_DEPTH = 8
const MAX_OPEN = 512
const CHUNK = 8192
const MAX_VALUE = 500
const MAX_BOOKINGS = 5
const MAX_OWN_TEXT = 40_000
const QUOTE_CLASSES = new Set(['gmail_quote', 'gmail_quote_container', 'moz-cite-prefix', 'moz-forward-container', 'yahoo_quoted', 'protonmail_quote'])
const QUOTE_MARKS = ['blockquote', 'gmail_quote', 'moz-cite-prefix', 'moz-forward-container', 'yahoo_quoted', 'protonmail_quote', 'divrplyfwdmsg', 'appendonsend', 'outlookmessageheader']
const BLOCK = new Set(['address', 'article', 'blockquote', 'br', 'div', 'dd', 'dt', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul'])
const HIDDEN = new Set(['script', 'style', 'title'])
const VALUE_ATTRIBUTE = { meta: 'content', time: 'datetime', a: 'href', link: 'href', img: 'src', data: 'value' }
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

const text = (value) => {
  const v = Array.isArray(value) ? value[0] : value
  return typeof v === 'string' ? v : ''
}
const typeName = (value) => {
  const url = text(value).slice(0, MAX_VALUE).trim()
  return url.slice(Math.max(url.lastIndexOf('/'), url.lastIndexOf('#')) + 1)
}

function addProp(item, names, value) {
  for (const name of names) {
    if (item.count >= MAX_PROPS || Object.hasOwn(item.value, name)) continue
    item.count++
    Object.defineProperty(item.value, name, { value, enumerable: true, writable: true, configurable: true })
  }
}

const classesOf = (attributes) => String(attributes.class || '').slice(0, MAX_VALUE).split(' ')
const isQuote = (name, attributes) => name === 'blockquote' || classesOf(attributes).some((c) => QUOTE_CLASSES.has(c))

function cutsOff(attributes) {
  const id = String(attributes.id || '').slice(-32)
  return id.endsWith('divRplyFwdMsg') || id.endsWith('appendonsend') || classesOf(attributes).includes('OutlookMessageHeader')
}

function scan(html) {
  const scripts = []
  const items = []
  const open = []
  const scopes = []
  const texts = new Set()
  let script = null
  let total = 0
  let own = ''
  let quoted = 0
  let hidden = 0
  let cut = false
  const write = (value) => {
    if (!quoted && !hidden && !cut && own.length < MAX_OWN_TEXT) own += value.slice(0, MAX_OWN_TEXT - own.length)
  }

  function openTag(name, attributes) {
    const frame = { name, scope: false, text: null, quote: isQuote(name, attributes), hidden: HIDDEN.has(name) }
    if (BLOCK.has(name)) write('\n')
    cut ||= cutsOff(attributes)
    if (frame.quote) quoted++
    if (frame.hidden) hidden++
    const props = attributes.itemprop ? attributes.itemprop.slice(0, MAX_VALUE).split(' ').filter(Boolean).slice(0, 5) : []
    const parent = scopes[scopes.length - 1]
    if (attributes.itemscope !== undefined && total < MAX_ITEMS && scopes.length < MAX_DEPTH) {
      total++
      const item = { value: { '@type': typeName(String(attributes.itemtype || '').slice(0, MAX_VALUE).split(' ')[0]) }, count: 0 }
      if (parent && props.length) addProp(parent, props, item.value)
      else items.push(item.value)
      scopes.push(item)
      frame.scope = true
    } else if (parent && props.length) {
      const attribute = VALUE_ATTRIBUTE[name]
      const fixed = attribute && attributes[attribute] !== undefined ? attributes[attribute] : attributes.content
      if (fixed !== undefined) addProp(parent, props, fixed.slice(0, MAX_VALUE))
      else frame.text = { item: parent, props, parts: '' }
    }
    if (name === 'script' && String(attributes.type || '').trim().toLowerCase() === 'application/ld+json' && scripts.length < MAX_SCRIPTS) script = ''
    return frame
  }

  function closeFrame(frame) {
    if (frame.quote) quoted--
    if (frame.hidden) hidden--
    if (BLOCK.has(frame.name) && !VOID.has(frame.name)) write('\n')
    if (frame.scope) scopes.pop()
    if (frame.text) {
      texts.delete(frame.text)
      addProp(frame.text.item, frame.text.props, frame.text.parts.split('\n').join(' ').trim())
    }
    if (frame.name === 'script' && script !== null) {
      if (script.length <= MAX_JSON) scripts.push(script)
      script = null
    }
  }

  let overflow = 0
  const parser = new Parser({
    onopentag(name, attributes) {
      if (VOID.has(name)) {
        closeFrame(openTag(name, attributes))
        return
      }
      if (open.length >= MAX_OPEN) {
        overflow++
        return
      }
      const frame = openTag(name, attributes)
      open.push(frame)
      if (frame.text) texts.add(frame.text)
    },
    ontext(text) {
      if (script !== null) {
        if (script.length <= MAX_JSON) script += text
        return
      }
      write(text)
      for (const t of texts) if (t.parts.length < MAX_VALUE) t.parts += text.slice(0, MAX_VALUE - t.parts.length)
    },
    onclosetag(name) {
      if (VOID.has(name)) return
      if (overflow) {
        overflow--
        return
      }
      const frame = open.pop()
      if (frame) closeFrame(frame)
    }
  }, { decodeEntities: true })
  const source = html.slice(0, MAX_HTML)
  for (let at = 0; at < source.length && !overflow; at += CHUNK) parser.write(source.slice(at, at + CHUNK))
  parser.end()
  return { scripts, items, own: overflow ? '' : own }
}

export function ownTextOfHtml(html) {
  if (typeof html !== 'string' || !html) return null
  const lower = html.slice(0, MAX_HTML).toLowerCase()
  return QUOTE_MARKS.some((mark) => lower.includes(mark)) ? scan(html).own : null
}

const clean = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  let out = ''
  let space = false
  for (const c of String(value).slice(0, MAX_VALUE)) {
    if (c <= ' ' || (c >= '\u007f' && c <= '\u009f')) {
      space = out !== ''
      continue
    }
    out += space ? ` ${c}` : c
    space = false
  }
  return out.slice(0, 200)
}

const one = (value) => (Array.isArray(value) ? value[0] : value)
const object = (value) => {
  const v = one(value)
  return v && typeof v === 'object' ? v : {}
}
const nameOf = (value) => {
  const v = one(value)
  return clean(v && typeof v === 'object' ? v.name : v)
}

function addressOf(value) {
  const v = one(value)
  if (!v || typeof v !== 'object') return clean(v)
  return [v.streetAddress, [clean(v.postalCode), clean(v.addressLocality)].filter(Boolean).join(' ')].map(clean).filter(Boolean).join(', ')
}

function placeOf(value) {
  const place = object(value)
  return [nameOf(value), addressOf(place.address)].filter(Boolean).join(', ').slice(0, 200)
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/

export function isoTime(value) {
  const m = ISO.exec(text(value).slice(0, 40).trim())
  if (!m) return null
  const day = realDate(+m[1], +m[2], +m[3])
  if (day === null || +m[1] < 2000 || +m[1] > 2100) return null
  if (m[4] === undefined) return { ms: day, allDay: true, utc: false }
  if (+m[4] > 23 || +m[5] > 59 || +(m[6] || 0) > 59) return null
  let ms = day + ((+m[4] * 60 + +m[5]) * 60 + +(m[6] || 0)) * 1000
  const zone = m[7]
  if (zone && zone !== 'Z') {
    const digits = zone.slice(1).replace(':', '')
    ms -= (zone[0] === '-' ? -1 : 1) * (+digits.slice(0, 2) * 60 + +(digits.slice(2) || 0)) * 60_000
  }
  return { ms, allDay: false, utc: !!zone }
}

function span(startValue, endValue, { keepLastDay = false } = {}) {
  const start = isoTime(startValue)
  if (!start) return null
  const end = isoTime(endValue)
  const usable = end && end.allDay === start.allDay && end.utc === start.utc && end.ms > start.ms
  const last = usable && keepLastDay && start.allDay ? end.ms + 86_400_000 : usable ? end.ms : null
  return {
    start: stampOf(start.ms, start),
    end: last === null ? '' : stampOf(last, end),
    allDay: start.allDay
  }
}

const route = (from, to) => (from && to ? `${from} → ${to}` : from || to)
const titled = (...parts) => parts.filter(Boolean).join(' ')
const stop = (value) => nameOf(value) || clean(object(value).iataCode)

const BOOKINGS = {
  FlightReservation: (r, f) => ({
    title: titled('Flight', clean(object(f.airline).iataCode || object(f.provider).iataCode) + clean(f.flightNumber), route(stop(f.departureAirport), stop(f.arrivalAirport))),
    location: stop(f.departureAirport),
    when: span(f.departureTime, f.arrivalTime)
  }),
  TrainReservation: (r, t) => ({
    title: titled('Train', clean(t.trainNumber), route(stop(t.departureStation), stop(t.arrivalStation))),
    location: stop(t.departureStation),
    when: span(t.departureTime, t.arrivalTime)
  }),
  BusReservation: (r, t) => ({
    title: titled('Bus', clean(t.busNumber), route(stop(t.departureBusStop), stop(t.arrivalBusStop))),
    location: stop(t.departureBusStop),
    when: span(t.departureTime, t.arrivalTime)
  }),
  LodgingReservation: (r, place) => ({
    title: nameOf(place) || 'Accommodation',
    location: addressOf(place.address),
    when: span(r.checkinTime || r.checkinDate, r.checkoutTime || r.checkoutDate, { keepLastDay: true })
  }),
  FoodEstablishmentReservation: (r, place) => ({
    title: titled('Table at', nameOf(place) || 'the restaurant'),
    location: placeOf(place),
    when: span(r.startTime, r.endTime)
  }),
  RentalCarReservation: (r, car) => ({
    title: titled('Rental car', nameOf(r.provider) || nameOf(car)),
    location: placeOf(r.pickupLocation),
    when: span(r.pickupTime, r.dropoffTime)
  }),
  EventReservation: (r, event) => ({
    title: nameOf(event) || 'Event',
    location: placeOf(event.location),
    when: /Cancelled/.test(clean(event.eventStatus)) ? null : span(event.startDate || r.startTime, event.endDate || r.endTime, { keepLastDay: true })
  })
}

function booking(node) {
  const type = typeName(node['@type'])
  if (!Object.hasOwn(BOOKINGS, type) || /Cancelled/.test(clean(node.reservationStatus))) return null
  const found = BOOKINGS[type](node, object(node.reservationFor))
  if (!found.when || !found.title) return null
  const reference = clean(node.reservationNumber || node.reservationId)
  return { title: found.title.slice(0, 200), location: found.location, ...found.when, reference }
}

function walk(node, depth, visit, budget) {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH || budget.left <= 0) return
  budget.left--
  if (!Array.isArray(node)) visit(node)
  for (const value of Object.values(node)) walk(value, depth + 1, visit, budget)
}

export function bookingsInHtml(html) {
  if (typeof html !== 'string' || (!html.includes('ld+json') && !html.includes('itemscope'))) return []
  const { scripts, items } = scan(html)
  const roots = [...items]
  for (const source of scripts) {
    try {
      roots.push(JSON.parse(source))
    } catch {
      continue
    }
  }
  const out = []
  const seen = new Set()
  walk(roots, 0, (node) => {
    const found = out.length < MAX_BOOKINGS ? booking(node) : null
    const key = found && `${found.title}|${found.start}`
    if (found && !seen.has(key)) {
      seen.add(key)
      out.push(found)
    }
  }, { left: 2000 })
  return out
}
