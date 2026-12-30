import { createHash } from 'node:crypto'
import { sameHref } from './dav.js'
import { uidText } from './ics.js'
import { trimEndChar } from './trim.js'

const LONG_NAME = 240

export function uidHrefs(collection, uid, ext) {
  const base = trimEndChar(String(collection), '/')
  const identity = ext === '.ics' ? uidText(uid) : String(uid)
  const digest = createHash('sha256').update(identity).digest('hex').slice(0, 32)
  const fallback = `${base}/uid-${digest}${ext}`
  if (/^uid-[a-f0-9]{32}$/i.test(identity)) return [fallback]
  return [`${base}/${encodeURIComponent(uid)}${ext}`, fallback]
}

export function targetHrefs(collection, uid, ext, href) {
  if (typeof href !== 'string' || !href.startsWith('/')) return uidHrefs(collection, uid, ext)
  if (!uid) return [href]
  const names = uidHrefs(collection, uid, ext)
  return sameHref(href, names[0]) ? names : [href]
}

export function refusesName(err, href) {
  const name = href.slice(href.lastIndexOf('/') + 1)
  const slashed = /%2F/i.test(name)
  const long = name.length > LONG_NAME
  return err.davStatus === 400
    || (err.davStatus === 403 && slashed)
    || (err.davStatus === 500 && long)
    || (err.davStatus === 409 && (slashed || long || name.startsWith('.')))
}

export async function atUidName([first, fallback], send) {
  try {
    return await send(first)
  } catch (err) {
    if (!fallback || !refusesName(err, first)) throw err
    return send(fallback)
  }
}
