const MAX_HEADER = 8192
const MAX_DKIM = 20
const TOKEN = /^[a-z]+$/
const METHOD = /^[a-z0-9_-]+(?:\/[0-9]+)?$/
const HOST = /^[a-z0-9.-]+$/

function firstValue(headerLines, name) {
  const found = (headerLines || []).find((h) => h && h.key === name)
  if (!found || typeof found.line !== 'string') return null
  return found.line.slice(found.line.indexOf(':') + 1, found.line.indexOf(':') + 1 + MAX_HEADER)
}

function segments(text) {
  const out = []
  let words = []
  let word = ''
  let depth = 0
  let quoted = false
  const endWord = () => { if (word) words.push(word); word = '' }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (depth > 0) {
      if (c === '\\') i++
      else if (c === '(') depth++
      else if (c === ')') depth--
      continue
    }
    if (quoted) {
      if (c === '\\') { word += text[i + 1] ?? ''; i++ }
      else if (c === '"') quoted = false
      else word += c
      continue
    }
    if (c === '"') quoted = true
    else if (c === '(') { endWord(); depth = 1 }
    else if (c === ';') { endWord(); out.push(words); words = [] }
    else if (c === ' ' || c === '\t' || c === '\r' || c === '\n') endWord()
    else word += c
  }
  endWord()
  out.push(words)
  return out
}

function joinEquals(words) {
  const out = []
  for (const w of words) {
    const last = out.length ? out[out.length - 1] : ''
    if (out.length && (w.startsWith('=') || last.endsWith('='))) out[out.length - 1] = last + w
    else out.push(w)
  }
  return out
}

function pair(word) {
  const eq = word.indexOf('=')
  if (eq < 0) return null
  return [word.slice(0, eq).toLowerCase(), word.slice(eq + 1).toLowerCase()]
}

function parseResults(value) {
  const segs = segments(value)
  const id = (segs[0][0] || '').toLowerCase()
  const result = { authservId: HOST.test(id) ? id : '', spf: '', dkim: [], dmarc: '' }
  for (const seg of segs.slice(1)) {
    const words = joinEquals(seg)
    const head = words.length ? pair(words[0]) : null
    if (!head || !METHOD.test(head[0]) || !TOKEN.test(head[1])) continue
    const method = head[0].split('/')[0]
    if (method === 'dkim') {
      if (result.dkim.length >= MAX_DKIM) continue
      const d = words.slice(1).map(pair).find((p) => p && p[0] === 'header.d')
      result.dkim.push({ result: head[1], domain: d && HOST.test(d[1]) ? d[1] : '' })
    } else if ((method === 'spf' || method === 'dmarc') && !result[method]) {
      result[method] = head[1]
    }
  }
  return result
}

function receivedBy(value) {
  if (value === null) return ''
  for (const words of segments(value)) {
    const at = words.findIndex((w) => w.toLowerCase() === 'by')
    if (at >= 0 && at + 1 < words.length) {
      const host = words[at + 1].toLowerCase()
      return HOST.test(host) ? host : ''
    }
  }
  return ''
}

export function authResults(headerLines) {
  const value = firstValue(headerLines, 'authentication-results')
  if (value === null) return null
  const parsed = parseResults(value)
  return { authservId: parsed.authservId, receivedBy: receivedBy(firstValue(headerLines, 'received')), spf: parsed.spf, dkim: parsed.dkim, dmarc: parsed.dmarc }
}
