import { listEntry, LIST_QUERY } from './messageEntry.js'

const MAX_ADDRESSES = 10
const MAX_RESULTS = 100
const SKIPPED = new Set(['\\Junk', '\\Trash'])
const LAST = new Set(['\\All', '\\Flagged', '\\Important'])

export function addressList(value) {
  const list = (Array.isArray(value) ? value : [value]).map((v) => (typeof v === 'string' ? v.trim() : ''))
  const ok = list.length <= MAX_ADDRESSES && list.every((a) => a.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+$/.test(a))
  return ok ? list : null
}

const exact = (entry, wanted) => [entry.fromAddress, ...entry.to, ...entry.cc, ...entry.bcc].some((a) => wanted.has(String(a || '').toLowerCase()))

async function searchFolder(client, path, criteria, wanted, stopped) {
  const lock = await client.getMailboxLock(path)
  try {
    const found = await client.search(criteria, { uid: true })
    if (found === false) throw new Error('search refused')
    if (!found.length) return { total: 0, hits: [] }
    const hits = []
    for (let end = found.length; end > 0 && !stopped(); end -= MAX_RESULTS) {
      const uids = found.slice(Math.max(0, end - MAX_RESULTS), end)
      for await (const msg of client.fetch(uids, LIST_QUERY, { uid: true })) {
        const { entry } = listEntry(msg, path)
        if (exact(entry, wanted)) hits.push({ entry, key: msg.envelope?.messageId || '' })
      }
    }
    return { total: hits.length, hits }
  } finally {
    lock.release()
  }
}

export async function mailWith(run, addresses, stopped = () => false) {
  const criteria = { or: addresses.flatMap((a) => [{ from: a }, { to: a }, { cc: a }, { bcc: a }]) }
  const wanted = new Set(addresses.map((a) => a.toLowerCase()))
  const listed = await run((client) => client.list())
  const rank = (f) => (LAST.has(f.specialUse) ? 1 : 0)
  const folders = listed
    .filter((f) => !f.flags?.has('\\Noselect') && !f.flags?.has('\\NonExistent') && !SKIPPED.has(f.specialUse))
    .sort((a, b) => rank(a) - rank(b))
  const seen = new Set()
  const messages = []
  const failed = []
  let total = 0
  for (const folder of folders) {
    if (stopped()) break
    try {
      const found = await run((client) => searchFolder(client, folder.path, criteria, wanted, stopped), 1)
      total += found.total
      for (const { entry, key } of found.hits) {
        if (key && seen.has(key) && LAST.has(folder.specialUse)) { total--; continue }
        if (key) seen.add(key)
        messages.push(entry)
      }
    } catch {
      failed.push(folder.path)
    }
  }
  messages.sort((a, b) => new Date(b.date) - new Date(a.date))
  return { messages: messages.slice(0, MAX_RESULTS), total, failed }
}
