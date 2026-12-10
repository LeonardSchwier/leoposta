export interface MailtoDraft { to: string[], cc: string[], bcc: string[], subject: string, body: string }

const MAX_RECIPIENTS = 20
const MAX_SUBJECT = 998
const MAX_BODY = 20_000
const MAX_LINK = 200_000

function decode(s: string): string {
  try { return decodeURIComponent(s.replace(/\+/g, '%2B')) } catch { return '' }
}

function oneLine(s: string): string {
  let out = ''
  for (const c of s) {
    const control = c < ' ' || c === '\u007f'
    if (control) { if (!out.endsWith(' ')) out += ' ' } else out += c
  }
  return out.trim()
}

function plainAddress(s: string): boolean {
  if (s.length > 254) return false
  const at = s.indexOf('@')
  if (at < 1 || at !== s.lastIndexOf('@') || at === s.length - 1) return false
  for (const c of s) if (c <= ' ' || c === '\u007f' || '<>"\'(),;:[]\\'.includes(c)) return false
  return true
}

function addresses(list: string, into: string[]): void {
  for (const part of list.split(',')) {
    if (into.length >= MAX_RECIPIENTS) return
    const a = decode(part).trim()
    if (plainAddress(a)) into.push(a)
  }
}

export function parseMailto(href: string): MailtoDraft | null {
  const text = String(href || '').trim()
  if (text.length > MAX_LINK || text.slice(0, 7).toLowerCase() !== 'mailto:') return null
  const rest = text.slice(7)
  const q = rest.indexOf('?')
  const path = q < 0 ? rest : rest.slice(0, q)
  const query = q < 0 ? '' : rest.slice(q + 1)
  const draft: MailtoDraft = { to: [], cc: [], bcc: [], subject: '', body: '' }
  addresses(path, draft.to)
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=')
    if (eq < 0) continue
    const key = pair.slice(0, eq).toLowerCase()
    const value = pair.slice(eq + 1)
    if (key === 'to') addresses(value, draft.to)
    else if (key === 'cc') addresses(value, draft.cc)
    else if (key === 'bcc') addresses(value, draft.bcc)
    else if (key === 'subject') draft.subject = oneLine(decode(value)).slice(0, MAX_SUBJECT)
    else if (key === 'body') draft.body = decode(value).replace(/\r\n?/g, '\n').slice(0, MAX_BODY)
  }
  return draft
}
