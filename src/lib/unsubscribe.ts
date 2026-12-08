export interface UnsubscribeMailto {
  to: string
  subject: string
  body: string
}

export interface UnsubscribeHeader {
  url: string | null
  mailto: UnsubscribeMailto | null
  oneClick?: boolean
}

export interface Unsubscribe {
  url: string | null
  mailto: UnsubscribeMailto | null
  source: 'header' | 'body'
}

const WORDS = /unsubscribe|opt[- ]?out|abmelden|abbestellen|austragen|abonnement k[üu]ndigen|d[ée]sabonner|d[ée]sinscri|darse de baja|cancelar suscripci[oó]n|disiscriviti|cancella iscrizione|uitschrijven|afmelden|avsluta prenumeration|odhl[aá]sit|wypisz/i
const URL_IN_TEXT = /https:\/\/[^\s<>"')\]]{1,2000}/

function safeHttps(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 2048) return null
  let u: URL
  try { u = new URL(raw.trim()) } catch { return null }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return null
  return u.toString()
}

function fromHtml(html: string): string | null {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const a of doc.querySelectorAll('a[href]')) {
    const label = [a.textContent || '', a.getAttribute('title') || '', a.getAttribute('aria-label') || ''].join(' ').replace(/\s+/g, ' ').trim()
    if (label.length > 200 || !WORDS.test(label)) continue
    const href = safeHttps(a.getAttribute('href'))
    if (href) return href
  }
  return null
}

function trimTrailingPunctuation(url: string): string {
  let end = url.length
  while (end > 0 && '.,;:!?'.includes(url[end - 1])) end--
  return url.slice(0, end)
}

function fromText(text: string): string | null {
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 2000 || !WORDS.test(lines[i])) continue
    for (const line of [lines[i], lines[i + 1] ?? '']) {
      const m = URL_IN_TEXT.exec(line)
      const href = m ? safeHttps(trimTrailingPunctuation(m[0])) : null
      if (href) return href
    }
  }
  return null
}

export function bodyUnsubscribeLink(html: string, text: string): string | null {
  return (html ? fromHtml(html) : null) ?? (text ? fromText(text) : null)
}

export function unsubscribeFor(msg: { body?: string, bodyHtml?: string, unsubscribe?: UnsubscribeHeader | null }): Unsubscribe | null {
  const h = msg.unsubscribe
  if (h && (h.url || h.mailto)) return { url: h.url, mailto: h.mailto, source: 'header' }
  const url = bodyUnsubscribeLink(msg.bodyHtml || '', msg.body || '')
  return url ? { url, mailto: null, source: 'body' } : null
}
