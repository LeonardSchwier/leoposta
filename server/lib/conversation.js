import { LIST_QUERY, listEntry } from './messageEntry.js'
import { findSentPath } from './imap.js'
import { isUnreachable } from './offline/read.js'

export const LIMITS = { folders: 4, rounds: 2, ids: 20, candidates: 100, messages: 30 }

const ID = /<[^<>\s"\\]{1,250}>/g
const HEADERS = ['references', 'in-reply-to']
const QUERY = { ...LIST_QUERY, headers: HEADERS }

export const idsIn = (text) => String(text ?? '').match(ID) ?? []

function linksOf(msg) {
  const headers = msg.headers ? String(msg.headers).replace(/\r?\n[ \t]+/g, ' ') : ''
  return [...idsIn(headers), ...idsIn(msg.envelope?.inReplyTo)]
}

const ownIdOf = (msg) => idsIn(msg.envelope?.messageId)[0] ?? ''

const named = (boxes, name) => boxes.find((b) => String(b.name || b.path).toLowerCase() === name)?.path

const capped = (ids) => (ids.length <= LIMITS.ids ? ids : [ids[0], ...ids.slice(1 - LIMITS.ids)])

const criteriaFor = (ids) => ({
  or: ids.flatMap((id) => [{ header: { 'message-id': id } }, { header: { references: id } }, { header: { 'in-reply-to': id } }])
})

async function inFolder(client, path, fn) {
  const lock = await client.getMailboxLock(path)
  try {
    return await fn()
  } finally {
    lock.release()
  }
}

async function openedMessage(client, folder, uid) {
  return inFolder(client, folder, () => client.fetchOne(String(uid), QUERY, { uid: true }))
}

async function foldersToSearch(client, folder) {
  const boxes = (await client.list()).filter((b) => !b.flags?.has('\\Noselect') && !b.flags?.has('\\NonExistent'))
  const inbox = boxes.find((b) => String(b.path).toUpperCase() === 'INBOX')?.path
  const archive = boxes.find((b) => b.specialUse === '\\Archive')?.path ?? named(boxes, 'archive') ?? boxes.find((b) => b.specialUse === '\\All')?.path
  const wanted = [folder, inbox, findSentPath(boxes), archive].filter(Boolean)
  return [...new Set(wanted)].slice(0, LIMITS.folders)
}

async function searchFolder(client, path, ids, fetched) {
  return inFolder(client, path, async () => {
    const found = await client.search(criteriaFor(ids), { uid: true })
    if (found === false) throw new Error('search refused')
    const all = [...(found || [])].sort((a, b) => a - b)
    const uids = all.slice(-LIMITS.candidates).filter((u) => !fetched.has(`${path}\u0000${u}`))
    const messages = []
    if (uids.length) for await (const msg of client.fetch(uids, QUERY, { uid: true })) messages.push(msg)
    return { messages, cut: all.length > LIMITS.candidates }
  })
}

export async function conversationOf(run, { folder, uid }, stopped = () => false) {
  const opened = await run((client) => openedMessage(client, folder, uid))
  if (!opened) return null
  const known = new Set([ownIdOf(opened), ...linksOf(opened)].filter(Boolean))
  const fetched = new Set([`${folder}\u0000${opened.uid}`])
  const members = [{ entry: { ...listEntry(opened, folder).entry, current: true }, id: ownIdOf(opened) }]
  const taken = new Set([ownIdOf(opened)].filter(Boolean))
  const failed = new Set()
  let truncated = false
  const folders = known.size ? await run((client) => foldersToSearch(client, folder)) : []
  const searched = new Set()

  for (let round = 0; round < LIMITS.rounds && !stopped(); round++) {
    const pending = [...known].filter((id) => !searched.has(id))
    if (!pending.length) break
    const ids = capped(pending)
    if (ids.length < pending.length) truncated = true
    for (const id of pending) searched.add(id)
    for (const path of folders) {
      if (stopped()) break
      let result
      try {
        result = await run((client) => searchFolder(client, path, ids, fetched), 1)
      } catch (err) {
        if (isUnreachable(err)) throw err
        failed.add(path)
        continue
      }
      if (result.cut) truncated = true
      for (const msg of result.messages) {
        const id = ownIdOf(msg)
        const links = linksOf(msg)
        if (msg.flags?.has('\\Draft') || !(known.has(id) || links.some((l) => known.has(l)))) continue
        fetched.add(`${path}\u0000${msg.uid}`)
        if (id && taken.has(id)) continue
        if (id) { taken.add(id); known.add(id) }
        for (const l of links) known.add(l)
        members.push({ entry: { ...listEntry(msg, path).entry, current: false }, id })
      }
    }
  }

  const [current, ...others] = members.map((m) => m.entry)
  others.sort((a, b) => new Date(b.date) - new Date(a.date))
  if (others.length >= LIMITS.messages || known.size > searched.size) truncated = true
  const messages = [current, ...others.slice(0, LIMITS.messages - 1)].sort((a, b) => new Date(a.date) - new Date(b.date))
  return { messages, truncated, failed: [...failed] }
}
