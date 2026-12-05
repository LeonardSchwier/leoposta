export type Segment = { text: string; href?: string }

const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\bmailto:[^\s<>"']+/gi
const DOMAIN_RE = /[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/y
const LOCAL = /[A-Za-z0-9._%+-]/
const WORD = /[A-Za-z0-9_]/

type Found = { index: number; text: string }

function nextEmail(text: string, pos: number): Found | null {
  for (let at = text.indexOf('@', pos + 1); at >= 0; at = text.indexOf('@', at + 1)) {
    let runStart = at
    while (runStart > pos && LOCAL.test(text[runStart - 1])) runStart--
    let start = -1
    for (let s = runStart; s < at; s++) {
      const before = s > 0 && WORD.test(text[s - 1])
      if (before !== WORD.test(text[s])) { start = s; break }
    }
    if (start < 0) continue
    DOMAIN_RE.lastIndex = at + 1
    const d = DOMAIN_RE.exec(text)
    if (d) return { index: start, text: text.slice(start, at + 1 + d[0].length) }
  }
  return null
}

function nextLink(text: string, pos: number): Found | null {
  LINK_RE.lastIndex = pos
  const m = LINK_RE.exec(text)
  return m ? { index: m.index, text: m[0] } : null
}

function* findLinks(text: string): Generator<Found> {
  let pos = 0
  let link: Found | null | undefined
  let email: Found | null | undefined
  while (pos <= text.length) {
    if (link === undefined || (link && link.index < pos)) link = nextLink(text, pos)
    if (email === undefined || (email && email.index < pos)) email = nextEmail(text, pos)
    const pick = link && (!email || link.index <= email.index) ? link : email
    if (!pick) return
    yield pick
    pos = pick.index + pick.text.length
  }
}

const TRAILING_CHARS = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', "'", '"', '»', '”', '’'])

function trimTrailing(url: string): string {
  let end = url.length
  while (end > 0 && TRAILING_CHARS.has(url[end - 1])) end--
  let out = url.slice(0, end)
  const opens = (url.match(/\(/g) || []).length
  if (opens && url.slice(out.length).startsWith(')') && (out.match(/\)/g) || []).length < opens) out += ')'
  return out
}

export function linkify(text: string): Segment[] {
  const out: Segment[] = []
  let last = 0
  for (const m of findLinks(text)) {
    const raw = m.text
    const url = raw.includes('@') && !/^(https?:|www\.|mailto:)/i.test(raw) ? raw : trimTrailing(raw)
    if (!url) continue
    const start = m.index
    if (start > last) out.push({ text: text.slice(last, start) })
    let href: string
    if (/^www\./i.test(url)) href = `https://${url}`
    else if (/^(https?|mailto):/i.test(url)) href = url
    else href = `mailto:${url}`
    out.push({ text: url, href })
    last = start + url.length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}
