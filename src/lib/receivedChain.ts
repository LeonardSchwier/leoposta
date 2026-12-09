export interface Hop {
  from: string
  ip: string
  by: string
  date: string
}

function unfold(headers: string): string[] {
  const lines: string[] = []
  for (const line of headers.split(/\r?\n/)) {
    if (line === '') break
    if ((line.startsWith(' ') || line.startsWith('\t')) && lines.length) lines[lines.length - 1] += ' ' + line.trim()
    else lines.push(line)
  }
  return lines
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/

function withoutAddress(fromPart: string): string {
  let rest = fromPart.trim()
  for (let i = 0; i < 2 && rest.endsWith(')'); i++) {
    const open = rest.lastIndexOf('(')
    if (open < 0) break
    const inner = rest.slice(open + 1, -1)
    if (!inner.includes('[') && !IPV4.test(inner)) break
    rest = rest.slice(0, open).trim()
  }
  return rest
}

function hop(value: string): Hop {
  const semi = value.lastIndexOf(';')
  const date = semi >= 0 ? value.slice(semi + 1).trim() : ''
  const route = semi >= 0 ? value.slice(0, semi) : value
  const words = route.split(/\s+/)
  const byAt = words.indexOf('by')
  const by = byAt >= 0 && byAt + 1 < words.length ? words[byAt + 1] : ''
  const fromPart = route.startsWith('from ') ? route.slice(5, byAt >= 0 ? route.indexOf(' by ') : undefined).trim() : ''
  const bracket = /\[(?:IPv6:)?([0-9A-Fa-f:.]{2,45})\]/.exec(fromPart)
  const paren = /\((\d{1,3}(?:\.\d{1,3}){3})\)/.exec(fromPart)
  const ip = bracket ? bracket[1] : paren ? paren[1] : ''
  return { from: withoutAddress(fromPart), ip, by, date }
}

export function receivedChain(headers: string): Hop[] {
  return unfold(headers)
    .filter((l) => /^received:/i.test(l))
    .map((l) => hop(l.slice(l.indexOf(':') + 1).trim()))
    .reverse()
}
