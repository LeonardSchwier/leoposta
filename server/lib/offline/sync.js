import { simpleParser } from 'mailparser'
import { listEntry, LIST_QUERY } from '../messageEntry.js'
import { cleanSnippet } from '../snippet.js'
import { createPacer } from './bandwidth.js'
import { DEFAULT_SCOPE, sinceOf, isCopied } from './scope.js'

const META_BATCH = 500
const BODY_BATCH = 20
export const DEFAULT_MAX_BYTES = 100 * 1024 * 1024
const BODY_BYTE_BUDGET = 25 * 1024 * 1024
export const FULL_CHECK_MS = 24 * 60 * 60 * 1000
const REPORT_MS = 2000
const REPORT_COST_FACTOR = 20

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

async function fetchFresh(client, store, folder, uids) {
  for (const batch of chunks(uids.slice().reverse(), META_BATCH)) {
    const rows = []
    for await (const m of client.fetch(batch.join(','), { ...LIST_QUERY, size: true }, { uid: true })) rows.push(rowOf(m, folder))
    store.putMessages(folder, rows)
  }
}

const fullCheckKey = (folder) => `fullcheck:${folder}`

function recentlyChecked(store, folder, now) {
  const at = Date.parse(store.getMeta(fullCheckKey(folder)) || '')
  return Number.isFinite(at) && now.getTime() - at < FULL_CHECK_MS && now.getTime() >= at
}

function canResync(client, store, folder, since, now) {
  if (since || !(client.enabled instanceof Set) || !client.enabled.has('QRESYNC')) return null
  if (typeof client.on !== 'function' || typeof client.off !== 'function') return null
  const known = store.getFolder(folder)
  if (!known || known.uidvalidity == null || known.highestmodseq == null || known.synced_at == null) return null
  if (!recentlyChecked(store, folder, now)) return null
  try {
    return { changedSince: BigInt(known.highestmodseq), uidValidity: BigInt(known.uidvalidity) }
  } catch {
    return null
  }
}

function watchChanges(client, folder) {
  const seen = { vanished: [], flags: new Map() }
  const onExpunge = (e) => { if (e && e.path === folder && e.vanished && Number.isInteger(e.uid)) seen.vanished.push(e.uid) }
  const onFlags = (e) => { if (e && e.path === folder && Number.isInteger(e.uid) && e.flags) seen.flags.set(e.uid, [...e.flags]) }
  client.on('expunge', onExpunge)
  client.on('flags', onFlags)
  return { seen, stop: () => { client.off('expunge', onExpunge); client.off('flags', onFlags) } }
}

async function resyncPass(client, store, folder, seen) {
  const local = new Set(store.uids(folder))
  const gone = seen.vanished.filter((u) => local.has(u))
  if (gone.length) store.removeUids(folder, gone)
  for (const [uid, flags] of seen.flags) {
    const row = store.message(folder, uid)
    if (row && JSON.stringify(JSON.parse(row.flags)) !== JSON.stringify(flags)) store.setFlags(folder, uid, flags)
  }
  const top = store.uids(folder).reduce((max, uid) => Math.max(max, uid), 0)
  const found = await client.search({ uid: `${top + 1}:*` }, { uid: true })
  if (!Array.isArray(found)) return false
  await fetchFresh(client, store, folder, found.filter((u) => u > top))
  return Number(client.mailbox.exists) === store.uids(folder).length
}

async function metadataPass(client, store, folder, serverUids, current) {
  const local = new Set(store.uids(folder))
  const server = new Set(serverUids)
  const gone = [...local].filter((u) => !server.has(u))
  if (gone.length) store.removeUids(folder, gone)
  await fetchFresh(client, store, folder, serverUids.filter((u) => !local.has(u)))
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

export async function syncAccount({ client, store, onProgress = () => {}, maxBytes = DEFAULT_MAX_BYTES, batch = BODY_BATCH, shouldStop = () => false, hasRoom = () => true, pace = createPacer(), scope = DEFAULT_SCOPE, now = () => new Date(), clock = () => performance.now() }) {
  const failed = []
  const listed = await client.list()
  const boxes = listed.filter((b) => isCopied(scope, b.path))
  const since = sinceOf(scope.scope, now())
  for (const b of listed) if (!isCopied(scope, b.path)) store.dropFolder(b.path)
  const state = { folders: boxes.length, available: listed.map((b) => b.path), messages: 0, bodies: 0, failed, done: false, paused: '', resynced: 0 }
  let nextReport = 0
  const report = () => {
    const startedAt = clock()
    const c = store.counts()
    onProgress({ ...state, messages: c.messages, bodies: c.bodies, bytes: c.bytes, failed: [...failed], usage: store.usage(maxBytes) })
    const endedAt = clock()
    nextReport = endedAt + Math.max(REPORT_MS, (endedAt - startedAt) * REPORT_COST_FACTOR)
  }
  const reportIfDue = () => { if (clock() >= nextReport) report() }
  const opened = []
  for (const box of boxes) {
    if (shouldStop()) break
    let lock
    const resync = canResync(client, store, box.path, since, now())
    const watcher = resync ? watchChanges(client, box.path) : null
    try {
      lock = await (resync ? client.getMailboxLock(box.path, resync) : client.getMailboxLock(box.path))
    } catch (e) {
      watcher?.stop()
      failed.push({ folder: box.path, error: e.message })
      continue
    }
    watcher?.stop()
    try {
      const validity = Number(client.mailbox.uidValidity)
      const known = store.getFolder(box.path)
      const resynced = resync && client.mailbox.qresync === true && client.mailbox.highestModseq && known && known.uidvalidity === validity
        ? await resyncPass(client, store, box.path, watcher.seen)
        : false
      store.setFolder(box.path, { delimiter: box.delimiter, specialUse: box.specialUse })
      if (known && known.uidvalidity != null && known.uidvalidity !== validity) store.resetFolder(box.path, validity)
      store.setFolder(box.path, { uidvalidity: validity, uidnext: Number(client.mailbox.uidNext) || null })
      if (resynced) {
        state.resynced++
        store.setFolder(box.path, { syncedAt: now().toISOString(), highestmodseq: client.mailbox.highestModseq })
      } else {
        const serverUids = await client.search(since ? { since } : { all: true }, { uid: true })
        if (!Array.isArray(serverUids)) throw new Error('The mail server did not list the messages')
        const modseq = await modseqOf(client, box.path)
        await metadataPass(client, store, box.path, serverUids, modseq)
        store.setFolder(box.path, { syncedAt: now().toISOString(), highestmodseq: modseq })
        store.setMeta(fullCheckKey(box.path), now().toISOString())
      }
      opened.push(box.path)
      reportIfDue()
      if (!state.paused && !(await bodyPass(client, store, box.path, { maxBytes, batch, onBody: reportIfDue, hasRoom, pace }))) state.paused = 'low-disk'
    } finally {
      lock.release()
    }
  }
  if (!shouldStop() && !failed.length && listed.some(b => b.path.toUpperCase() === 'INBOX')) {
    const paths = new Set(listed.map(b => b.path))
    const pending = store.pending()
    for (const folder of store.folders()) {
      if (!folder.synced_at || paths.has(folder.path)) continue
      const waiting = pending.some(op => op.folder === folder.path || op.payload.to === folder.path ||
        (op.kind === 'folder-rename' && folder.path.startsWith(op.folder + (folder.delimiter || '/'))))
      if (!waiting) store.dropFolder(folder.path)
    }
  }
  state.done = !shouldStop() && !state.paused
  report()
  return { folders: opened }
}
