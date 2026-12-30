export interface MergeCard {
  uid: string
  name?: string
  emails?: string[]
  href?: string
  vcf?: string
}

export interface DuplicateGroup<T extends MergeCard> {
  cards: T[]
  sameAddress: boolean
}

const isList = (vcf: string) => parse(vcf).lines.some((line) =>
  (line.name === 'KIND' || line.name === 'X-ADDRESSBOOKSERVER-KIND') && line.value.trim().toLowerCase() === 'group')
const nameKey = (name = '') => name.toLowerCase().replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ')

function joiner(size: number) {
  const parent = Array.from({ length: size }, (_, i) => i)
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])))
  return { root, join: (a: number, b: number) => { parent[root(a)] = root(b) } }
}

function compatible(a = '', b = ''): boolean {
  const [short, long] = [nameKey(a), nameKey(b)].map((k) => k.split(' ').filter(Boolean)).sort((x, y) => x.length - y.length)
  return short.every((t) => long.some((u) => u.startsWith(t) || t.startsWith(u)))
}

export function findDuplicates<T extends MergeCard>(contacts: T[]): DuplicateGroup<T>[] {
  const cards = contacts.filter((c) => c.vcf && !isList(c.vcf))
  const any = joiner(cards.length)
  const byAddress = joiner(cards.length)
  const join = (keys: (card: T) => string[], sets: ReturnType<typeof joiner>[]) => {
    const first = new Map<string, number>()
    cards.forEach((card, i) => {
      for (const key of keys(card)) {
        const other = first.get(key)
        if (other === undefined) first.set(key, i)
        else for (const set of sets) set.join(i, other)
      }
    })
  }
  join((c) => (c.emails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean), [any, byAddress])
  join((c) => [nameKey(c.name)].filter((k) => k && !k.includes('@') && k !== '(unknown)'), [any])
  const groups = new Map<number, number[]>()
  cards.forEach((_, i) => groups.set(any.root(i), [...(groups.get(any.root(i)) ?? []), i]))
  return [...groups.values()].filter((g) => g.length > 1).map((g) => ({
    cards: g.map((i) => cards[i]),
    sameAddress: g.every((i) => byAddress.root(i) === byAddress.root(g[0]) && g.every((k) => compatible(cards[i].name, cards[k].name)))
  }))
}

export function referencedByList(lists: MergeCard[], uids: string[]): boolean {
  return lists.some((c) => c.vcf && isList(c.vcf) && uids.some((uid) => uid && c.vcf!.replace(/\r?\n[ \t]/g, '').includes(uid)))
}

interface Line { group: string, name: string, head: string, value: string }

const SINGLE = new Set(['FN', 'N', 'BDAY', 'ANNIVERSARY', 'GENDER', 'ORG', 'TITLE', 'ROLE', 'NICKNAME', 'KIND'])
const BINARY = new Set(['PHOTO', 'LOGO', 'SOUND', 'KEY'])
const SKIPPED = new Set(['BEGIN', 'END', 'VERSION', 'UID', 'REV', 'PRODID'])
const LABELS: Record<string, string> = { FN: 'Name', N: 'Name parts', BDAY: 'Birthday', ORG: 'Organization', TITLE: 'Title', ROLE: 'Role', NICKNAME: 'Nickname', ANNIVERSARY: 'Anniversary', GENDER: 'Gender' }
const MAX_BYTES = 64 * 1024

interface Parsed { version: string, uid: string, lines: Line[], problem: string }

function parse(vcf: string): Parsed {
  const out: Parsed = { version: '', uid: '', lines: [], problem: '' }
  let begins = 0
  for (const raw of vcf.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    if (!raw.trim()) continue
    const head = /^(?:[^:"]|"[^"]*")*/.exec(raw)![0]
    const m = head.length < raw.length ? /^(?:([\w-]+)\.)?([\w-]+)/.exec(head) : null
    if (!m || /ENCODING=QUOTED-PRINTABLE|;QUOTED-PRINTABLE/i.test(head)) { out.problem = 'uses an old card format'; continue }
    const line = { group: m[1] ?? '', name: m[2].toUpperCase(), head: head.slice(m[1] ? m[1].length + 1 : 0), value: raw.slice(head.length + 1) }
    if (line.name === 'BEGIN' && ++begins > 1) out.problem = 'contains another card'
    if (line.name !== 'BEGIN' && line.name !== 'END' && /(BEGIN|END):[ \t]*VCARD/i.test(line.value)) out.problem = 'contains text that reads as a card boundary'
    if (line.name === 'VERSION') out.version = line.value.trim()
    if (line.name === 'UID') out.uid = line.value
    if (!SKIPPED.has(line.name) && line.value.replace(/;/g, '').trim()) out.lines.push(line)
  }
  if (out.version !== '3.0' && out.version !== '4.0') out.problem = 'uses an old card format'
  return out
}

const unescape = (v: string) => v.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c))
const escape = (v: string) => v.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
const readable = (line: Line) => line.value.split(/(?<!\\);/).map(unescape).map((s) => s.trim()).filter(Boolean).join(', ')

function same(line: Line): string {
  const value = line.value.trim()
  const head = line.name + line.head.slice(line.name.length)
  if (line.name === 'EMAIL') return `${head} ${value.replace(/^mailto:/i, '').toLowerCase()}`
  if (line.name === 'TEL') return `${head} ${value.replace(/^tel:/i, '').replace(/[\s()/.-]/g, '').toLowerCase()}`
  let end = value.length
  while (end > 0 && value[end - 1] === ';') end--
  return `${head} ${value.slice(0, end)}`
}

const signature = (lines: Line[]) => lines.map(same).sort().join('\n')

function fold(line: string): string {
  const encoder = new TextEncoder()
  const out: string[] = []
  let current = ''
  let bytes = 0
  for (const ch of line) {
    const size = encoder.encode(ch).length
    if (bytes + size > (out.length ? 74 : 75)) { out.push(current); current = ''; bytes = 0 }
    current += ch
    bytes += size
  }
  out.push(current)
  return out.join('\r\n ')
}

export function previewFields(vcf: string): string[] {
  return parse(vcf).lines.map((line) => {
    const field = LABELS[line.name] ?? line.name
    const params = line.head.slice(line.name.length)
    const value = BINARY.has(line.name) ? 'Included' : readable(line)
    return field + params + ': ' + value
  })
}

export interface Merged<T extends MergeCard> {
  keep: T
  remove: T[]
  vcf: string
  lost: string[]
  blocked: string
}

export function mergeCards<T extends MergeCard>(cards: T[]): Merged<T> {
  const parsed = cards.map((card) => ({ card, ...parse(card.vcf ?? '') }))
  const size = (p: typeof parsed[number]) => p.lines.length + (p.lines.some((l) => l.name === 'PHOTO') ? 100 : 0)
  const [first, ...rest] = [...parsed].sort((a, b) => size(b) - size(a))
  const lines = [...first.lines]
  const notes = lines.filter((l) => l.name === 'NOTE' && !l.group && !l.head.includes(';')).map((l) => unescape(l.value))
  const addNote = (text: string) => { if (!notes.join('\n').includes(text)) notes.push(text) }
  const have = new Set(lines.filter((l) => !l.group).map(same))
  const lost: string[] = []
  const groupNames = new Set(lines.map((l) => l.group.toLowerCase()))
  const groupsSeen = new Set([...groupNames].filter(Boolean).map((g) => signature(lines.filter((l) => l.group.toLowerCase() === g))))
  let counter = 0
  for (const other of rest) {
    const done = new Set<string>()
    for (const line of other.lines) {
      if (line.group) {
        const key = line.group.toLowerCase()
        if (done.has(key)) continue
        done.add(key)
        const unit = other.lines.filter((l) => l.group.toLowerCase() === key)
        const sign = signature(unit)
        if (groupsSeen.has(sign)) continue
        groupsSeen.add(sign)
        let name = ''
        do name = `merged${++counter}`; while (groupNames.has(name))
        lines.push(...unit.map((l) => ({ ...l, group: name })))
        continue
      }
      if (line.name === 'NOTE' && !line.head.includes(';')) { addNote(unescape(line.value)); continue }
      if (have.has(same(line))) continue
      const mine = lines.find((l) => l.name === line.name)
      if (BINARY.has(line.name) && mine) { lost.push(line.name.toLowerCase()); continue }
      if (SINGLE.has(line.name) && mine) {
        if (readable(line).toLowerCase() === readable(mine).toLowerCase()) {
          if (line.head.slice(line.name.length) !== mine.head.slice(mine.name.length)) lost.push(line.name.toLowerCase() + ' parameters')
          continue
        }
        if (LABELS[line.name]) addNote(`${LABELS[line.name]}: ${readable(line)}`)
        else lost.push(line.name.toLowerCase())
        continue
      }
      have.add(same(line))
      lines.push(line)
    }
  }
  const out = lines.filter((l) => l.name !== 'NOTE' || l.group || l.head.includes(';')).map((l) => `${l.group ? `${l.group}.` : ''}${l.head}:${l.value}`)
  if (notes.length) out.push(`NOTE:${escape(notes.join('\n'))}`)
  const vcf = ['BEGIN:VCARD', `VERSION:${first.version}`, `UID:${first.uid || first.card.uid}`, ...out, 'END:VCARD'].map(fold).join('\r\n') + '\r\n'
  let blocked = parsed.find((p) => p.problem)?.problem ?? ''
  if (!blocked && parsed.some((p) => p.version !== first.version)) blocked = 'uses two different card versions'
  if (!blocked && new TextEncoder().encode(vcf).length > MAX_BYTES) blocked = 'would become too large'
  return { keep: first.card, remove: rest.map((p) => p.card), vcf, lost: [...new Set(lost)], blocked }
}
