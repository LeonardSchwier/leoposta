import { listEntry, LIST_QUERY } from './messageEntry.js'
import { addSnippets } from './snippet.js'

const MAX_ADDRESSES = 10
const PER_FOLDER = 50
const MAX_RESULTS = 100
const SKIPPED = new Set(['\\Junk', '\\Trash', '\\All'])

export function addressList(value) {
  const list = (Array.isArray(value) ? value : [value]).map((v) => (typeof v === 'string' ? v.trim() : ''))
  const ok = list.length <= MAX_ADDRESSES && list.every((a) => a.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+$/.test(a))
  return ok ? list : null
}

async function searchFolder(client, path, criteria) {
  const lock = await client.getMailboxLock(path)
  try {
    const found = await client.search(criteria, { uid: true })
    if (found === false) throw new Error('search refused')
    if (!found.length) return { total: 0, messages: [] }
    const uids = [...found].sort((a, b) => a - b).slice(-PER_FOLDER)
    const messages = []
    const previews = []
    for await (const msg of client.fetch(uids, LIST_QUERY, { uid: true })) {
      const { entry } = listEntry(msg, path)
      messages.push(entry)
      previews.push({ entry, uid: msg.uid, bodyStructure: msg.bodyStructure })
    }
    await addSnippets(client, previews)
    return { total: found.length, messages }
  } finally {
    lock.release()
  }
}

export async function mailWith(client, addresses) {
  const criteria = { or: addresses.flatMap((a) => [{ from: a }, { to: a }, { cc: a }]) }
  const folders = (await client.list()).filter((f) => !f.flags?.has('\\Noselect') && !SKIPPED.has(f.specialUse))
  const messages = []
  const failed = []
  let total = 0
  for (const folder of folders) {
    try {
      const found = await searchFolder(client, folder.path, criteria)
      total += found.total
      messages.push(...found.messages)
    } catch (err) {
      if (client.usable === false) throw err
      failed.push(folder.path)
    }
  }
  messages.sort((a, b) => new Date(b.date) - new Date(a.date))
  return { messages: messages.slice(0, MAX_RESULTS), total, failed }
}
