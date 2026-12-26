import crypto from 'node:crypto'
import { davErrorResponse } from '../dav.js'
import { realDav } from '../davCollections.js'

const KINDS = {
  calendar: { type: 'text/calendar; charset=utf-8', ext: '.ics' },
  card: { type: 'text/vcard; charset=utf-8', ext: '.vcf' },
  task: { type: 'text/calendar; charset=utf-8', ext: '.ics' },
}
const UID_LINE = /^UID([^:\r\n]*):.*$/m
const DAV_OPS = new Set(['dav-put', 'dav-delete'])

export const isDavOp = (op) => DAV_OPS.has(op.kind)

const uidOf = (data) => (UID_LINE.exec(data) || [])[0]?.replace(/^UID[^:]*:/, '').trim() || ''

export function queuePut(store, { kind, collection, href, uid, data, etag, create }) {
  store.transaction(() => {
    const earlier = store.pending().filter((op) => op.kind === 'dav-put' && op.payload.href === href)
    for (const op of earlier) store.completeOp(op.id)
    const base = earlier.length ? earlier[0].payload.etag : etag || ''
    store.upsertObjects(kind, collection, [{ href, etag: base, uid: uid || uidOf(data), data }])
    store.enqueue({ kind: 'dav-put', folder: collection, uid: 0, payload: { type: kind, href, uid: uid || uidOf(data), data, etag: base, ...(create && !earlier.length ? { create: true } : {}) } })
  })
}

export function queueDelete(store, { kind, collection, href, etag }) {
  store.transaction(() => {
    const earlier = kind === 'task' ? store.pending().filter((op) => op.kind === 'dav-put' && op.payload.href === href) : []
    for (const op of earlier) store.completeOp(op.id)
    store.removeObjects(kind, [href])
    if (earlier[0]?.payload.create) return
    const base = earlier.length ? earlier[0].payload.etag : etag
    store.enqueue({ kind: 'dav-delete', folder: collection, uid: 0, payload: { type: kind, href, etag: base || '' } })
  })
}

const stripQuotes = (value) => String(value || '').replace(/^W\//, '').replace(/"/g, '')
const quoted = (etag) => `"${etag}"`

async function putCopy({ acct, store, dav, op }) {
  const { type, href, data } = op.payload
  const spec = KINDS[type]
  const copyUid = `${op.payload.uid || 'item'}-offline-${crypto.randomBytes(4).toString('hex')}`
  const copyData = data.replace(new RegExp(UID_LINE.source, 'gm'), `UID:${copyUid}`)
  const copyHref = `${href.slice(0, href.lastIndexOf('/') + 1)}${encodeURIComponent(copyUid)}${spec.ext}`
  const r = await dav.request('PUT', copyHref, copyData, spec.type, acct, undefined, { 'If-None-Match': '*' })
  store.upsertObjects(type, op.folder, [{ href: copyHref, etag: stripQuotes(r.headers && r.headers.etag), uid: copyUid, data: copyData }])
}

async function replayPut({ acct, store, dav, op }) {
  const { type, href, data, etag } = op.payload
  const headers = etag ? { 'If-Match': quoted(etag) } : { 'If-None-Match': '*' }
  try {
    const r = await dav.request('PUT', href, data, KINDS[type].type, acct, undefined, headers)
    store.upsertObjects(type, op.folder, [{ href, etag: stripQuotes(r.headers && r.headers.etag), uid: op.payload.uid, data }])
    store.completeOp(op.id)
    return 'done'
  } catch (err) {
    if (err.davStatus === 412 && op.payload.create) {
      store.completeOp(op.id)
      return 'done'
    }
    if (err.davStatus !== 412 && !(err.davStatus === 404 && etag)) throw err
    await putCopy({ acct, store, dav, op })
    store.failOp(op.id, err.davStatus === 404
      ? 'It was deleted on the server meanwhile. Your edit was saved as a separate copy.'
      : 'It was changed on the server meanwhile. Your edit was saved as a separate copy.')
    return 'failed'
  }
}

async function replayDelete({ acct, store, dav, op }) {
  const { href, etag } = op.payload
  try {
    await dav.request('DELETE', href, null, null, acct, undefined, etag ? { 'If-Match': quoted(etag) } : {})
    store.completeOp(op.id)
    return 'done'
  } catch (err) {
    if (err.davStatus === 404 || err.davStatus === 410) { store.completeOp(op.id); return 'done' }
    if (err.davStatus === 412) {
      store.failOp(op.id, 'It was changed on the server meanwhile, so it was not deleted.')
      return 'failed'
    }
    throw err
  }
}

export async function flushDavOutbox({ acct, store, dav = realDav, shouldStop = () => false }) {
  const counts = { done: 0, failed: 0 }
  for (const op of store.pending().filter(isDavOp)) {
    if (shouldStop()) break
    try {
      const outcome = await (op.kind === 'dav-put' ? replayPut : replayDelete)({ acct, store, dav, op })
      counts[outcome]++
    } catch (err) {
      if (davErrorResponse(err, acct).code === 'dav_unreachable') {
        store.noteAttempt(op.id, err.message)
        throw err
      }
      store.failOp(op.id, String((err && err.message) || 'The change could not be applied').slice(0, 200))
      counts.failed++
    }
  }
  return counts
}
