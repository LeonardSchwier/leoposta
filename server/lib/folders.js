export function folderParam(value, fallback = 'INBOX') {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || value.trim() === '') return null
  return value
}

export const INVALID_FOLDER = 'folder must be a non-empty mailbox path'

const num = (v) => (typeof v === 'number' ? v : undefined)

export function toFolderEntry(mb) {
  const flags = mb.flags instanceof Set ? mb.flags : new Set(mb.flags || [])
  return {
    id: mb.path,
    name: mb.name,
    parentId: mb.parentPath || null,
    delimiter: mb.delimiter || null,
    noselect: flags.has('\\Noselect') || flags.has('\\NonExistent'),
    specialUse: mb.specialUse || undefined,
    exists: num(mb.status?.messages) ?? num(mb.exists),
    unseen: num(mb.status?.unseen) ?? num(mb.unseen)
  }
}

export function childPath(parent, delimiter, name) {
  return parent ? `${parent}${delimiter || '/'}${name}` : name
}

export function descendantsDeepestFirst(list, path) {
  const d = list.find((mb) => mb.path === path)?.delimiter || list.find((mb) => mb.delimiter)?.delimiter || '/'
  const prefix = path + d
  return list
    .map((mb) => mb.path)
    .filter((p) => p.startsWith(prefix))
    .sort((a, b) => b.split(d).length - a.split(d).length || b.localeCompare(a))
}

export function imapErrorText(err) {
  const resp = err && err.responseText ? String(err.responseText).trim() : ''
  return resp || (err && err.message) || String(err)
}

export function isImapRefusal(err) {
  return Boolean(err && (err.responseStatus === 'NO' || err.responseStatus === 'BAD'))
}
