import { simpleParser } from 'mailparser'

const INDEX = /^(0|[1-9]\d{0,5})$/
const MAX_FILENAME_CHARS = 200
const FALLBACK_NAME = 'attachment'
const GENERIC_TYPE = 'application/octet-stream'

export async function parseMessageSource(source) {
  const parsed = await simpleParser(source)
  if (parsed.text || parsed.html || parsed.attachments?.length) return parsed
  const repaired = Buffer.isBuffer(source) ? repairBoundary(source) : null
  return repaired ? simpleParser(repaired) : parsed
}

export function repairBoundary(source) {
  const text = source.toString('latin1')
  const m = /\r?\n\r?\n/.exec(text)
  if (!m) return null
  const head = text.slice(0, m.index)
  const ct = /^content-type:[^\n]*(?:\r?\n[ \t][^\n]*)*/im.exec(head)
  if (!ct || !/^content-type:\s*multipart\//i.test(ct[0])) return null
  const declared = /boundary\s*=\s*(?:"([^"]*)"|([^\s;]+))/i.exec(ct[0])
  if (!declared) return null
  const used = /^--([^\r\n]{1,200}?)[ \t]*\r?$/m.exec(text.slice(m.index + m[0].length))
  const boundary = used?.[1].replace(/--$/, '')
  if (!boundary || boundary === (declared[1] ?? declared[2]) || boundary.includes('"')) return null
  const fixedCt = ct[0].replace(declared[0], `boundary="${boundary}"`)
  const fixedHead = head.slice(0, ct.index) + fixedCt + head.slice(ct.index + ct[0].length)
  return Buffer.concat([Buffer.from(fixedHead, 'latin1'), source.subarray(Buffer.byteLength(head, 'latin1'))])
}

function isCalendarBodyPart(att) {
  return String(att.contentType || '').toLowerCase() === 'text/calendar' && !att.filename && att.contentDisposition !== 'attachment'
}

function isEmbedded(att) {
  return (att.related === true && !!att.contentId && att.contentDisposition !== 'attachment') || isCalendarBodyPart(att)
}

const ARMORED_MESSAGE_START = /^(?:\xef\xbb\xbf)?\s*-----BEGIN PGP MESSAGE-----/
const ENCRYPTED_FILE_NAME = /\.(?:gpg|pgp|asc)$/i
const SESSION_KEY_TAGS = new Set([1, 3])

export function isEncryptedFile(att) {
  const content = att && att.content
  if (!content || !content.length) return false
  const head = Buffer.from(content.subarray(0, 256)).toString('latin1')
  if (ARMORED_MESSAGE_START.test(head)) return true
  if (!ENCRYPTED_FILE_NAME.test(String(att.filename || ''))) return false
  const b = content[0]
  if (!(b & 0x80)) return false
  const tag = b & 0x40 ? b & 0x3f : (b >> 2) & 0x0f
  return SESSION_KEY_TAGS.has(tag)
}

export function listAttachments(attachments = []) {
  return attachments.map((att, index) => ({
    id: String(index),
    filename: att.filename ? safeFilename(att.filename) : `${FALLBACK_NAME}-${index + 1}`,
    contentType: att.contentType || '',
    size: att.content?.length ?? att.size ?? 0,
    contentId: att.contentId || undefined,
    ...(isEmbedded(att) ? { inline: true } : {}),
    ...(isEncryptedFile(att) ? { encrypted: true } : {})
  }))
}

export function mergePgpAttachments(attachments, pgpAttachments = []) {
  const covered = pgpAttachments.map((p, i) => ({ ...p, filename: safeFilename(p.filename), id: `pgp-${i}` }))
  const outside = attachments.map(({ inline: _inline, ...a }) => ({ ...a, outside: true }))
  return [...covered, ...outside]
}

export function outsideAttachments(attachments, all, covered) {
  const same = (a, b) => (a.filename || '') === (b.filename || '') && a.contentType === b.contentType && !!a.content && !!b.content && Buffer.compare(a.content, b.content) === 0
  return attachments.filter((a) => !covered.some((c) => same(all[Number(a.id)], c)))
}

export function attachmentAt(attachments, id) {
  if (typeof id !== 'string' || !INDEX.test(id)) return null
  return attachments[Number(id)] ?? null
}

export function bodyStructureAttachments(root) {
  const found = []
  const walk = (node, inRelated = false) => {
    if (!node || typeof node !== 'object') return
    const type = String(node.type || '')
    if (type.startsWith('multipart/')) {
      for (const child of node.childNodes || []) walk(child, type === 'multipart/related')
      return
    }
    if (inRelated && node.id && node.disposition !== 'attachment') return
    const filename = node.dispositionParameters?.filename || node.parameters?.name
    if (filename || node.disposition === 'attachment' || type === 'message/rfc822') {
      found.push({
        filename: safeFilename(filename),
        contentType: type,
        size: node.size || 0,
        contentId: node.id || undefined
      })
    }
  }
  walk(root)
  return found
}

export function safeFilename(name) {
  const cleaned = String(name ?? '')
    .toWellFormed()
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/]/g, '_')
    .trim()
  const bounded = Array.from(cleaned).slice(0, MAX_FILENAME_CHARS).join('')
  return bounded || FALLBACK_NAME
}

export function contentDispositionHeader(name) {
  const filename = safeFilename(name)
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  if (ascii === filename) return `attachment; filename="${ascii}"`
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  )
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

export function safeContentType(value) {
  if (typeof value !== 'string') return GENERIC_TYPE
  const base = value.split(';')[0].trim().toLowerCase()
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(base) ? base : GENERIC_TYPE
}
