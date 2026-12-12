import { createFolder, renameFolder, deleteFolder } from '../folderOps.js'
import { childPath, isImapRefusal, imapErrorText } from '../folders.js'

export const FOLDER_KINDS = new Set(['folder-create', 'folder-rename', 'folder-delete'])

export const isFolderOp = (op) => FOLDER_KINDS.has(op.kind)

const delimiterOf = (store, ...paths) => {
  for (const p of paths) {
    const f = p && store.getFolder(p)
    if (f && f.delimiter) return f.delimiter
  }
  return store.folders().find((f) => f.delimiter)?.delimiter || '/'
}

function rootPrefix(store, delimiter) {
  const others = store.folders().map((f) => f.path).filter((p) => p.toUpperCase() !== 'INBOX')
  const prefix = `INBOX${delimiter}`
  return others.length > 0 && others.every((p) => p.startsWith(prefix)) ? prefix : ''
}

export function queueFolderCreate(store, { name, parentId }) {
  const delimiter = delimiterOf(store, parentId)
  if (parentId && !store.getFolder(parentId)) return null
  const path = parentId ? childPath(parentId, delimiter, name.trim()) : rootPrefix(store, delimiter) + name.trim()
  if (store.getFolder(path)) return null
  store.transaction(() => {
    store.setFolder(path, { delimiter })
    store.enqueue({ kind: 'folder-create', folder: path, uid: 0, payload: {} })
  })
  return path
}

export function queueFolderRename(store, { from, to, name }) {
  const current = store.getFolder(from)
  if (!current || from.toUpperCase() === 'INBOX') return null
  const delimiter = current.delimiter || delimiterOf(store)
  const target = to || childPath(from.includes(delimiter) ? from.slice(0, from.lastIndexOf(delimiter)) : '', delimiter, name.trim())
  if (target === from || store.getFolder(target)) return null
  store.transaction(() => {
    store.renameFolderTree(from, target, delimiter)
    store.enqueue({ kind: 'folder-rename', folder: target, uid: 0, payload: { from, to: target } })
  })
  return target
}

export function queueFolderDelete(store, { path }) {
  const current = store.getFolder(path)
  if (!current || path.toUpperCase() === 'INBOX') return false
  store.transaction(() => {
    store.deleteFolderTree(path, current.delimiter || delimiterOf(store))
    store.enqueue({ kind: 'folder-delete', folder: path, uid: 0, payload: {} })
  })
  return true
}

export async function runFolderOp(client, op) {
  try {
    if (op.kind === 'folder-create') return await createFolder(client, op.folder)
    if (op.kind === 'folder-rename') return await renameFolder(client, op.payload.from, op.payload.to)
    return await deleteFolder(client, op.folder)
  } catch (err) {
    if (isImapRefusal(err)) err.message = imapErrorText(err)
    throw err
  }
}

export function undoFolderOp(store, op) {
  if (op.kind === 'folder-rename') {
    const delimiter = store.getFolder(op.payload.to)?.delimiter || '/'
    if (store.getFolder(op.payload.to) && !store.getFolder(op.payload.from)) store.renameFolderTree(op.payload.to, op.payload.from, delimiter)
  } else if (op.kind === 'folder-create') {
    store.dropEmptyFolder(op.folder)
  }
}
