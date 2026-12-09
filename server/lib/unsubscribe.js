const MAX_URL = 2048

function headerValue(headerLines, name) {
  const found = (headerLines || []).find((h) => h && h.key === name)
  if (!found || typeof found.line !== 'string') return ''
  const line = found.line.replace(/\r?\n[ \t]+/g, ' ')
  return line.slice(line.indexOf(':') + 1).trim()
}

function bracketed(value) {
  const out = []
  let from = 0
  while (out.length < 8) {
    const open = value.indexOf('<', from)
    if (open < 0) break
    const close = value.indexOf('>', open + 1)
    if (close < 0) break
    const inner = value.slice(open + 1, close).trim()
    const nested = inner.lastIndexOf('<')
    out.push(nested >= 0 ? inner.slice(nested + 1) : inner)
    from = close + 1
  }
  return out
}

function safeHttps(raw) {
  if (raw.length > MAX_URL) return null
  let u
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return null
  return u.toString()
}

function mailto(raw) {
  if (raw.length > MAX_URL) return null
  let u
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'mailto:') return null
  let to
  try { to = decodeURIComponent(u.pathname).trim() } catch { return null }
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+$/.test(to)) return null
  return { to, subject: u.searchParams.get('subject') || '', body: u.searchParams.get('body') || '' }
}

export function listUnsubscribe(headerLines) {
  const value = headerValue(headerLines, 'list-unsubscribe')
  if (!value) return null
  let url = null
  let mail = null
  for (const entry of bracketed(value)) {
    if (!url && /^https:/i.test(entry)) url = safeHttps(entry)
    else if (!mail && /^mailto:/i.test(entry)) mail = mailto(entry)
  }
  if (!url && !mail) return null
  const post = headerValue(headerLines, 'list-unsubscribe-post')
  return { url, mailto: mail, oneClick: !!url && /List-Unsubscribe=One-Click/i.test(post) }
}
