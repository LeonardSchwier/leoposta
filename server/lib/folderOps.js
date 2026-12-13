import { MailActionError } from './removal.js'
import { descendantsDeepestFirst } from './folders.js'

const GONE = 'The folder no longer exists on the server'

export async function createFolder(client, path) {
  const list = await client.list()
  if (list.some((mb) => mb.path === path)) return path
  const created = await client.mailboxCreate(path)
  return (created && created.path) || path
}

export async function renameFolder(client, from, to) {
  const list = await client.list()
  if (!list.some((mb) => mb.path === from)) {
    if (list.some((mb) => mb.path === to)) return to
    throw new MailActionError(GONE)
  }
  const renamed = await client.mailboxRename(from, to)
  return (renamed && renamed.newPath) || to
}

export async function deleteFolder(client, path) {
  const list = await client.list()
  for (const p of descendantsDeepestFirst(list, path)) await client.mailboxDelete(p)
  try {
    await client.mailboxDelete(path)
  } catch (err) {
    const still = (await client.list()).some((m) => m.path === path)
    if (still) throw err
  }
  return true
}
