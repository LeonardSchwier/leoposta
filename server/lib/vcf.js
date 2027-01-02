import { unfoldLines, parseProperty, unescapeText, escapeText } from './ics.js'
import { vcardPhone } from './vcardPhone.js'

export const MAX_CARD_BYTES = 64 * 1024
export const MAX_CARDS_PER_IMPORT = 500

export function parseVcf(blob) {
  const text = typeof blob === 'string' ? blob : String(blob ?? '')
  if (!text || !text.includes('BEGIN:VCARD')) {
    return { cards: [], errors: ['no cards found (empty or malformed vCard blob)'] }
  }

  const beginRe = /BEGIN:[ \t]*VCARD/gi
  const endRe = /END:[ \t]*VCARD/gi
  const cards = []
  const errors = []
  let cursor = 0
  while (cursor < text.length) {
    const beginM = beginRe.exec(text)
    if (!beginM || beginM.index < cursor) break
    const beginIdx = beginM.index
    endRe.lastIndex = beginIdx
    const endM = endRe.exec(text)
    if (!endM) {
      errors.push(`card #${cards.length + errors.length + 1}: unterminated (no END:VCARD)`)
      break
    }
    const spanEnd = endM.index + endM[0].length
    const raw = text.slice(beginIdx, spanEnd).trim()
    cursor = spanEnd
    const next = raw.slice(1).search(/\nBEGIN:[ \t]*VCARD/i)
    if (next >= 0) {
      errors.push(`card #${cards.length + errors.length + 1}: unterminated (no END:VCARD)`)
      cursor = beginRe.lastIndex = beginIdx + next + 2
      continue
    }
    if (!raw) continue
    if (!/^[ \t]*BEGIN:[ \t]*VCARD/.test(raw)) {
      errors.push(`card #${cards.length + errors.length + 1}: does not start with BEGIN:VCARD`)
      continue
    }
    const hasVersion = /(?:^|\r?\n)VERSION:[^\r\n]*/i.test(raw)
    if (!hasVersion) {
      errors.push(`card #${cards.length + errors.length + 1}: missing required VERSION line`)
      continue
    }
    if (Buffer.byteLength(raw, 'utf8') > MAX_CARD_BYTES) {
      errors.push(`card #${cards.length + errors.length + 1}: too large (${Buffer.byteLength(raw, 'utf8')} > ${MAX_CARD_BYTES} bytes)`)
      continue
    }
    const um = raw.replace(/\r?\n[ \t]/g, '').match(/^[ \t]*(?:[\w-]+\.)?UID(?:;[^:\r\n]*)?:([^\r\n]+)/im)
    const uid = um ? um[1].trim().replace(/^urn:uuid:/i, '') : `leoposta_${Date.now()}_${cards.length}`
    let card = raw.replace(/\r?\n/g, '\r\n')
    if (!um) card = card.replace(/^(BEGIN:[ \t]*VCARD\r\n)/i, `$1UID:${uid}\r\n`)
    if (!/(?:^|\r\n)(?:[\w-]+\.)?FN[;:]/i.test(card)) {
      const c = parseCard(card)
      const fn = c.name || c.email || c.org || c.phone || uid
      card = card.replace(/(\r\n)(END:[ \t]*VCARD)\s*$/i, `$1FN:${escapeText(fn)}$1$2`)
    }
    cards.push({ uid, raw: card + '\r\n' })
  }

  const overLimit = Math.max(0, cards.length - MAX_CARDS_PER_IMPORT)
  if (overLimit) errors.push(`too many cards (${cards.length} > ${MAX_CARDS_PER_IMPORT})`)
  return { cards: cards.slice(0, MAX_CARDS_PER_IMPORT), errors, overLimit }
}

export function storablePhoto(card) {
  return card.replace(/^((?:[\w-]+\.)?PHOTO[^:\r\n]*:data:[^,;\r\n\\]*(?:\r\n[ \t][^,;\r\n\\]*)*)\\?;([^,\r\n\\]*(?:\r\n[ \t][^,\r\n\\]*)*)\\?,/gim, '$1\\;$2\\,')
}

export function parseCard(vcf) {
  const c = { uid: '', name: '', emails: [], phones: [], org: '', notes: '', website: '', address: '', adr: null }
  let n = ''
  for (const line of unfoldLines(vcf)) {
    const p = parseProperty(line)
    if (!p) continue
    const v = p.value
    switch (p.name) {
      case 'UID': c.uid = v.trim().replace(/^urn:uuid:/i, ''); break
      case 'FN': c.name = unescapeText(v).trim(); break
      case 'N': n = v.split(';').map(unescapeText).map(x => x.trim()); break
      case 'EMAIL': if (v.trim()) c.emails.push(v.trim().replace(/^mailto:/i, '')); break
      case 'TEL': if (v.trim()) c.phones.push(vcardPhone(v)); break
      case 'ORG': c.org = unescapeText(v.split(/(?<!\\);/)[0]).trim(); break
      case 'NOTE': c.notes = unescapeText(v).trim(); break
      case 'URL': if (!c.website) c.website = v.trim(); break
      case 'ADR':
        if (!c.adr) {
          const f = v.split(/(?<!\\);/).map(unescapeText).map(x => x.trim())
          c.address = f.filter(Boolean).join(', ')
          c.adr = { street: [f[2], f[1]].filter(Boolean).join(' '), locality: f[3] || '', region: f[4] || '', postalCode: f[5] || '', country: f[6] || '' }
        }
        break
    }
  }
  if (!c.name && Array.isArray(n)) c.name = [n[3], n[1], n[2], n[0], n[4]].filter(Boolean).join(' ')
  return { ...c, email: c.emails[0] || '', phone: c.phones[0] || '' }
}
