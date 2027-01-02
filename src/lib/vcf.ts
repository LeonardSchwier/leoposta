import { buildVTimezone } from './tz'
import { vcardPhone } from '../../server/lib/vcardPhone.js'

export interface CalEvent {
  uid: string
  summary: string
  start: string
  end?: string
  location: string
  description: string
  allDay?: boolean
  href?: string
  ics?: string
  attendees?: string[]
  rrule?: string
  tzid?: string
}

function foldLine(line: string): string {
  if (line.length <= 75) return line
  const out: string[] = []
  let cur = line.slice(0, 73)
  out.push(cur)
  let i = 73
  while (i < line.length) {
    out.push(' ' + line.slice(i, i + 72))
    i += 72
  }
  return out.join('\r\n')
}

function escIcs(v: string): string {
  return (v || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

export function eventToICS(ev: Omit<CalEvent, 'uid'>, uid: string): string {
  const start = (ev.start || '').replace(/[-:]/g, '').split('T')[0].split('.')[0]
  const zoned = !ev.allDay && ev.tzid ? ev.tzid : null
  const tzp = zoned ? `;TZID=${zoned}` : ''
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//leoposta//EN',
    'CALSCALE:GREGORIAN',
    ...(zoned ? buildVTimezone(zoned, Number(start.slice(0, 4)) || new Date().getFullYear()) : []),
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').split('.')[0]}Z`,
  ]
  if (start) lines.push(ev.allDay ? `DTSTART;VALUE=DATE:${start}` : `DTSTART${tzp}:${ev.start}`)
  if (ev.end) lines.push(ev.allDay ? `DTEND;VALUE=DATE:${ev.end.replace(/[-:]/g, '')}` : `DTEND${tzp}:${ev.end}`)
  if (ev.summary) lines.push(`SUMMARY:${escIcs(ev.summary)}`)
  if (ev.location) lines.push(`LOCATION:${escIcs(ev.location)}`)
  if (ev.description) lines.push(`DESCRIPTION:${escIcs(ev.description)}`)
  if (ev.rrule && /^[A-Z0-9=;,:+-]+$/i.test(ev.rrule)) lines.push(`RRULE:${ev.rrule}`)
  if (ev.attendees && ev.attendees.length) {
    for (const rawAddr of ev.attendees) {
      const addr = (rawAddr || '').trim()
      if (!addr) continue
      const mailto = addr.toLowerCase().startsWith('mailto:') ? addr.slice(7) : addr
      const cn = mailto.split('@')[0] || mailto
      const cnEscaped = cn.replace(/;/g, '\\;').replace(/,/g, '\\,')
      lines.push(`ATTENDEE;CN=${cnEscaped};RSVP=TRUE:mailto:${mailto}`)
    }
  }
  lines.push('END:VEVENT', 'END:VCALENDAR')
  return lines.map(foldLine).join('\r\n')
}

export interface ContactInput {
  name?: string
  email?: string
  phone?: string
  org?: string
  notes?: string
  website?: string
  addressComponents?: { street?: string; locality?: string; region?: string; postalCode?: string; country?: string }
  uid?: string
  emails?: ValueRow[]
  phones?: ValueRow[]
  birthday?: string
  photo?: string | null
}

export interface ValueRow { value: string, was?: string, at?: number }

export function contactToVCF(name: string, email: string, phone: string, org: string, uid?: string): string {
  return contactToVCFObj({ name, email, phone, org, uid })
}

function escVcf(v: string): string {
  return (v || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
}

function foldOctets(line: string): string {
  const enc = new TextEncoder()
  const out: string[] = []
  let cur = ''
  let curBytes = 0
  for (const ch of line) {
    const b = enc.encode(ch).length
    const limit = out.length ? 74 : 75
    if (curBytes + b > limit) { out.push(cur); cur = ''; curBytes = 0 }
    cur += ch
    curBytes += b
  }
  out.push(cur)
  return out.join('\r\n ')
}

function propName(line: string): string {
  const m = /^(?:[A-Za-z0-9-]+\.)?([A-Za-z0-9-]+)[;:]/.exec(line)
  return m ? m[1].toUpperCase() : ''
}

const labelOwners = new Set([
  'TEL', 'EMAIL', 'PHOTO', 'ADR', 'URL', 'IMPP', 'X-ABRELATEDNAMES', 'X-SOCIALPROFILE', 'X-ABDATE'
])

function propertyGroup(line: string): string {
  return /^([A-Za-z0-9-]+)\./.exec(line)?.[1].toUpperCase() ?? ''
}

function labelGroups(lines: string[]): Set<string> {
  const groups = new Set<string>()
  for (const line of lines) {
    const group = propertyGroup(line)
    if (group && labelOwners.has(propName(line))) groups.add(group)
  }
  return groups
}

function unescVcf(v: string): string {
  return v.replace(/\\([nN,;\\])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch))
}

function splitLine(line: string): { head: string, value: string } {
  const head = /^(?:[^:"]|"[^"]*")*/.exec(line)![0]
  return { head, value: line.slice(head.length + 1) }
}

const components = (v: string) => v.split(/(?<!\\);/)

function addressParts(value: string): string[] {
  const f = components(value).map((x) => unescVcf(x).trim())
  return [[f[2], f[1]].filter(Boolean).join(' '), f[3] || '', f[4] || '', f[5] || '', f[6] || '']
}

function structuredName(name: string, stored?: string): string {
  const [, , , prefix = '', suffix = ''] = stored ? components(stored).map((x) => unescVcf(x).trim()) : []
  let rest = name
  const hasPrefix = !!prefix && rest.startsWith(prefix + ' ')
  if (hasPrefix) rest = rest.slice(prefix.length).trim()
  const hasSuffix = !!suffix && rest.endsWith(suffix)
  if (hasSuffix) {
    rest = rest.slice(0, -suffix.length)
    let end = rest.length
    while (end > 0 && (rest[end - 1] === ',' || rest[end - 1].trim() === '')) end--
    rest = rest.slice(0, end)
  }
  const words = rest.split(/\s+/).filter(Boolean)
  const family = words.length > 1 ? words[words.length - 1] : ''
  const given = words.length > 1 ? words.slice(0, -1).join(' ') : rest
  return [family, given, '', hasPrefix ? prefix : '', hasSuffix ? suffix : ''].map(escVcf).join(';')
}

export function contactToVCFObj(c: ContactInput, base?: string): string {
  const id = c.uid || 'leoposta-' + (globalThis.crypto?.randomUUID?.() ?? Date.now())
  const kept: string[] = []
  let version = '3.0'
  if (base) {
    const lines = base.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n')
    for (const line of lines) {
      const name = propName(line)
      if (!name || name === 'BEGIN' || name === 'END' || name === 'UID' || name === 'REV' || name === 'PRODID') continue
      if (name === 'VERSION') { version = line.slice(line.indexOf(':') + 1).trim() || version; continue }
      kept.push(line)
    }
  }
  const v4 = version.startsWith('4')
  const groups = labelGroups(kept)
  const added: string[] = []

  function shown(prop: string, last = false): number {
    const found = kept.map((line, i) => ({ line, i })).filter(({ line }) => propName(line) === prop && (!['EMAIL', 'TEL'].includes(prop) || splitLine(line).value.trim() !== ''))
    return (last ? found[found.length - 1] : found[0])?.i ?? -1
  }

  function put(at: number, unchanged: (value: string) => boolean, next: (value: string) => string, fresh: string): void {
    if (at < 0) { if (fresh) added.push(fresh); return }
    const { head, value } = splitLine(kept[at])
    if (unchanged(value)) return
    kept[at] = fresh ? `${head}:${next(value)}` : ''
  }

  const name = (c.name || '').trim()
  const fnAt = shown('FN', true)
  const renamed = fnAt < 0 || unescVcf(splitLine(kept[fnAt]).value).trim() !== name
  if (fnAt < 0) added.push(`FN:${escVcf(name)}`)
  else if (renamed) kept[fnAt] = `${splitLine(kept[fnAt]).head}:${escVcf(name)}`
  const nAt = shown('N')
  if (nAt < 0) added.push(`N:${structuredName(name)}`)
  else if (renamed) kept[nAt] = `${splitLine(kept[nAt]).head}:${structuredName(name, splitLine(kept[nAt]).value)}`

  function editedPhone(previous: string, value: string): string {
    const scheme = /^tel:/i.exec(previous.trim())?.[0]
    return scheme ? scheme + value : escVcf(value)
  }

  function putRows(prop: 'EMAIL' | 'TEL', rows: ValueRow[], fresh: (value: string) => string): void {
    const free = new Set(rows.filter((r) => r.was !== undefined))
    const gone: number[] = []
    let ordinal = -1
    kept.forEach((line, i) => {
      if (propName(line) !== prop) return
      const { head, value } = splitLine(line)
      const current = prop === 'TEL' ? vcardPhone(value) : value.trim().replace(/^mailto:/i, '')
      if (!current) return
      ordinal++
      const same = [...free].filter((r) => r.was === current)
      const taken = rows.some((r) => r.was === current && r.at !== undefined)
      const row = same.find((r) => r.at === ordinal) ?? (taken ? undefined : same[0])
      if (!row) { gone.push(i); return }
      free.delete(row)
      const next = row.value.trim()
      if (!next) gone.push(i)
      else if (next !== current) {
        const updated = prop === 'TEL' ? editedPhone(value, next) : (/^mailto:/i.test(value.trim()) ? 'mailto:' + next : next)
        kept[i] = `${head}:${updated}`
      }
    })
    for (const i of gone) kept[i] = ''
    for (const row of rows) if (row.was === undefined && row.value.trim()) added.push(fresh(row.value.trim()))
  }

  const newEmail = (email: string) => (v4 ? `EMAIL:${email}` : `EMAIL;TYPE=INTERNET:${email}`)
  const newPhone = (phone: string) => (v4 ? 'TEL;TYPE=cell:' : 'TEL;TYPE=CELL:') + escVcf(phone)
  if (c.emails) putRows('EMAIL', c.emails, newEmail)
  if (c.phones) putRows('TEL', c.phones, newPhone)
  if (c.birthday !== undefined) {
    const at = kept.findIndex((line) => propName(line) === 'BDAY')
    const fresh = c.birthday ? `BDAY:${v4 ? c.birthday.replace(/-/g, '') : c.birthday}` : ''
    if (at >= 0) kept[at] = fresh
    else if (fresh) added.push(fresh)
  }
  if (c.photo !== undefined) {
    for (let i = 0; i < kept.length; i++) if (propName(kept[i]) === 'PHOTO') kept[i] = ''
    const data = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(c.photo ?? '')
    if (data) added.push(v4 ? `PHOTO:data:image/${data[1]};base64,${data[2]}` : `PHOTO;ENCODING=b;TYPE=${data[1].toUpperCase()}:${data[2]}`)
  }

  const email = (c.email || '').trim()
  if (!c.emails) put(shown('EMAIL'), (v) => v.trim().replace(/^mailto:/i, '') === email, () => email,
    email && newEmail(email))
  const phone = (c.phone || '').trim()
  if (!c.phones) put(shown('TEL'), (v) => vcardPhone(v) === phone, (v) => editedPhone(v, phone),
    phone && newPhone(phone))
  const org = (c.org || '').trim()
  put(shown('ORG', true), (v) => unescVcf(components(v)[0]).trim() === org, (v) => [escVcf(org), ...components(v).slice(1)].join(';'),
    org && `ORG:${escVcf(org)}`)
  const notes = (c.notes || '').trim()
  put(shown('NOTE', true), (v) => unescVcf(v).trim() === notes, () => escVcf(c.notes || ''), notes && `NOTE:${escVcf(c.notes || '')}`)
  const website = (c.website || '').trim()
  put(shown('URL'), (v) => v.trim() === website, () => website, website && `URL:${website}`)

  const ac = c.addressComponents
  const address = [ac?.street, ac?.locality, ac?.region, ac?.postalCode, ac?.country].map((x) => (x || '').trim())
  const hasAddress = address.some(Boolean)
  const [street, locality, region, postalCode, country] = address.map(escVcf)
  put(shown('ADR'), (v) => addressParts(v).every((part, i) => part === address[i]),
    (v) => {
      const old = components(v)
      const sameStreet = addressParts(v)[0] === address[0]
      return [old[0] || '', sameStreet ? old[1] || '' : '', sameStreet ? old[2] || '' : street, locality, region, postalCode, country].join(';')
    },
    hasAddress ? `ADR;TYPE=HOME:;;${street};${locality};${region};${postalCode};${country}` : '')

  for (const group of labelGroups(kept)) groups.delete(group)
  if (groups.size) {
    kept.forEach((line, i) => {
      if (groups.has(propertyGroup(line)) && ['X-ABLABEL', 'X-ABADR'].includes(propName(line))) kept[i] = ''
    })
  }

  const lines = ['BEGIN:VCARD', `VERSION:${version}`, `UID:${id}`, ...kept.filter(Boolean), ...added, 'END:VCARD']
  return lines.map(foldOctets).join('\r\n') + '\r\n'
}

export function parseICSBlocks(ics: string): string[] {
  const norm = ics.replace(/\r\n/g, '\n').replace(/\\n/g, '\n')
  const blocks: string[] = []
  let cur: string[] | null = null
  for (const line of norm.split('\n')) {
    if (/^BEGIN:VEVENT/.test(line)) {
      if (cur) blocks.push(cur.join('\n'))
      cur = [line]
    } else if (/^END:VEVENT/.test(line)) {
      if (cur) { cur.push(line); blocks.push(cur.join('\n')); cur = null }
    } else if (cur) cur.push(line)
  }
  return blocks
}

export function cardExtras(vcf: string): { birthday: string, photo: string } {
  const lines = vcf.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')
  const find = (name: string) => lines.find((line) => propName(line) === name)
  const born = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(find('BDAY') ? splitLine(find('BDAY')!).value.trim() : '')
  const picture = find('PHOTO')
  let photo = ''
  if (picture) {
    const { head, value } = splitLine(picture)
    const type = /TYPE=(?:image\/)?(jpe?g|png|gif)/i.exec(head)?.[1].toLowerCase() ?? 'jpeg'
    const plain = value.trim().replace(/\\([,;])/g, '$1')
    if (/^data:image\/(?:jpeg|png|gif);base64,/i.test(plain)) photo = plain
    else if (/ENCODING=(?:b|BASE64)\b/i.test(head)) photo = `data:image/${type === 'jpg' ? 'jpeg' : type};base64,${value.replace(/\s/g, '')}`
  }
  return { birthday: born ? `${born[1]}-${born[2]}-${born[3]}` : '', photo }
}
