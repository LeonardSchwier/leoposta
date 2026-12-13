import { simpleParser } from 'mailparser'
import { listEntry, LIST_QUERY } from '../messageEntry.js'
import { cleanSnippet } from '../snippet.js'
import { createPacer } from './bandwidth.js'
import { DEFAULT_SCOPE, sinceOf, isCopied } from './scope.js'

const META_BATCH = 500
const BODY_BATCH = 20
export const DEFAULT_MAX_BYTES = 100 * 1024 * 1024
const BODY_BYTE_BUDGET = 25 * 1024 * 1024

const addressText = (list) => (list || []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).filter(Boolean).join(', ')
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

async function plainText(source) {
  try {
    const parsed = await simpleParser(source, { skipImageLinks: true, skipHtmlToText: false })
    return parsed.text || ''
  } catch {
    return ''
  }
}

function rowOf(m, folder) {
  const { entry } = listEntry(m, folder)
  return {
    uid: m.uid,
    flags: [...(m.flags || [])],
    date: m.internalDate ? new Date(m.internalDate).toISOString() : null,
    size: m.size || 0,
    messageId: m.envelope?.messageId || null,
    subject: entry.subject,
    from: addressText(m.envelope?.from),
    to: addressText(m.envelope?.to),
    hasAttachment: entry.hasAttachment,
    entry,
  }
}

async function modseqOf(client, path) {
  if (typeof client.status !== 'function') return null
  try {
    const status = await client.status(path, { highestModseq: true })
    return status?.highestModseq ?? null
  } catch {
    return null
  }
}

async function metadataPass(client, store, folder, serverUids, current) {
  const local = new Set(store.uids(folder))
  const server = new Set(serverUids)
  const gone = [...local].filter((u) => !server.has(u))
  if (gone.length) store.removeUids(folder, gone)
  const fresh = serverUids.filter((u) => !local.has(u))
  for (const batch of chunks(fresh.slice().reverse(), META_BATCH)) {
    const rows = []
    for await (const m of client.fetch(batch.join(','), { ...LIST_QUERY, size: true }, { uid: true })) rows.push(rowOf(m, folder))
    store.putMessages(folder, rows)
  }
  const kept = serverUids.filter((u) => local.has(u))
  const stored = store.getFolder(folder)?.highestmodseq
  const delta = stored != null && current != null
  if (delta && String(current) === String(stored)) return
  const range = delta ? '1:*' : null
  const options = delta ? { uid: true, changedSince: BigInt(stored) } : { uid: true }
  const wanted = new Set(kept)
  const sources = delta ? [range] : chunks(kept, META_BATCH).map((batch) => batch.join(','))
  for (const source of sources) {
    const rows = []
    for await (const m of client.fetch(source, { uid: true, flags: true }, options)) {
      if (!wanted.has(m.uid)) continue
      const flags = [...(m.flags || [])]
      if (JSON.stringify(JSON.parse(store.message(folder, m.uid).flags)) !== JSON.stringify(flags)) rows.push({ uid: m.uid, flags })
    }
    for (const r of rows) store.setFlags(folder, r.uid, r.flags)
  }
}

async function bodyPass(client, store, folder, { maxBytes, batch, onBody, hasRoom, pace }) {
  const wanted = store.missingBodies(folder, 1e9).filter((u) => (store.message(folder, u).size || 0) <= maxBytes)
  let group = []
  let budget = 0
  let enough = true
  const flush = async () => {
    if (!group.length || !enough) return
    if (!hasRoom()) { enough = false; return }
    const uids = group
    const fetched = budget
    const startedAt = Date.now()
    group = []
    budget = 0
    for await (const m of client.fetch(uids.join(','), { uid: true, source: true }, { uid: true })) {
      if (!m.source) continue
      const text = await plainText(m.source)
      store.saveBody(folder, m.uid, m.source, text, cleanSnippet(text))
      onBody()
    }
    await pace(fetched, startedAt)
  }
  for (const uid of wanted) {
    group.push(uid)
    budget += store.message(folder, uid).size || 0
    if (group.length >= batch || budget >= BODY_BYTE_BUDGET) await flush()
    if (!enough) break
  }
  await flush()
  return enough
}

export async function syncAccount({ client, store, onProgress = () => {}, maxBytes = DEFAULT_MAX_BYTES, batch = BODY_BATCH, shouldStop = () => false, hasRoom = () => true, pace = createPacer(), scope = DEFAULT_SCOPE, now = () => new Date() }) {
  const failed = []
  const listed = await client.list()
  const boxes = listed.filter((b) => isCopied(scope, b.path))
  const since = sinceOf(scope.scope, now())
  for (const b of listed) if (!isCopied(scope, b.path)) store.dropFolder(b.path)
  const state = { folders: boxes.length, available: listed.map((b) => b.path), messages: 0, bodies: 0, failed, done: false, paused: '' }
  const report = () => { const c = store.counts(); onProgress({ ...state, messages: c.messages, bodies: c.bodies, bytes: c.bytes, failed: [...failed], usage: store.usage(maxBytes) }) }
  const opened = []
  for (const box of boxes) {
    if (shouldStop()) break
    let lock
    try {
      lock = await client.getMailboxLock(box.path)
    } catch (e) {
      failed.push({ folder: box.path, error: e.message })
      continue
    }
    try {
      const validity = Number(client.mailbox.uidValidity)
      const known = store.getFolder(box.path)
      store.setFolder(box.path, { delimiter: box.delimiter, specialUse: box.specialUse })
      if (known && known.uidvalidity != null && known.uidvalidity !== validity) store.resetFolder(box.path, validity)
      store.setFolder(box.path, { uidvalidity: validity, uidnext: Number(client.mailbox.uidNext) || null })
      const serverUids = await client.search(since ? { since } : { all: true }, { uid: true })
      if (!Array.isArray(serverUids)) throw new Error('The mail server did not list the messages')
      const modseq = await modseqOf(client, box.path)
      await metadataPass(client, store, box.path, serverUids, modseq)
      store.setFolder(box.path, { syncedAt: new Date().toISOString(), highestmodseq: modseq })
      opened.push(box.path)
      report()
      if (!state.paused && !(await bodyPass(client, store, box.path, { maxBytes, batch, onBody: report, hasRoom, pace }))) state.paused = 'low-disk'
    } finally {
      lock.release()
    }
  }
  state.done = !shouldStop() && !state.paused
  report()
  return { folders: opened }
}
