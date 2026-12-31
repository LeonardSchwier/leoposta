import { ApiError, MailAPI } from '../api'
import { deleteMessage, getState, listScope, restoreMessage, selectMessage, updateMessage, type Folder, type MailMessage } from '../store'
import { specialFolderPath } from './specialFolders'
import { ownerOf, rowId } from './mailRef'

export type MessageAction =
  | 'read' | 'unread' | 'toggleRead'
  | 'star' | 'unstar' | 'toggleStar'
  | 'delete' | 'archive' | 'junk' | 'notJunk'
  | { moveTo: string }

export interface UndoMove {
  uid: string
  from: string
  to: string
}

export interface ActionHooks {
  notify: (text: string, undo?: UndoMove) => void
  changed: () => void
}

export const QUEUED_NOTE = 'Saved on this computer. It will reach the server when it can be reached.'

const SEEN = '\\Seen'
const FLAGGED = '\\Flagged'

export function hasFlag(m: Pick<MailMessage, 'flags'> | undefined, flag: string): boolean {
  const f = m?.flags || []
  return f.includes(flag) || f.includes(flag.replace(/^\\/, ''))
}

export function folderLabel(folders: ReadonlyArray<Folder>, path: string): string {
  if (path.toUpperCase() === 'INBOX') return 'Inbox'
  return folders.find((f) => f.id === path)?.name || path
}

export function isSpecialFolder(folders: ReadonlyArray<Folder>, path: string, use: string, fallback: string): boolean {
  return specialFolderPath(folders, use, fallback) === path
}

const running = new Map<string, FlagChange | null>()

const runKey = (account: string | null, folder: string, id: string) => `${account ?? ''}\u0000${folder}\u0000${id}`

export function isBusy(id: string, folder = getState().activeFolder): boolean {
  return running.has(runKey(listScope(), folder, id))
}

type FlagChange = { add: string[]; remove: string[] }

function flagChange(m: MailMessage, action: MessageAction): FlagChange | null {
  const toggle = (flag: string, on: boolean): FlagChange => (on ? { add: [flag], remove: [] } : { add: [], remove: [flag] })
  switch (action) {
    case 'read': return toggle(SEEN, true)
    case 'unread': return toggle(SEEN, false)
    case 'toggleRead': return toggle(SEEN, !hasFlag(m, SEEN))
    case 'star': return toggle(FLAGGED, true)
    case 'unstar': return toggle(FLAGGED, false)
    case 'toggleStar': return toggle(FLAGGED, !hasFlag(m, FLAGGED))
    default: return null
  }
}

function withFlags(flags: string[], { add, remove }: FlagChange): string[] {
  const bare = (f: string) => f.replace(/^\\/, '')
  const removed = new Set([...add, ...remove].map(bare))
  return [...flags.filter((f) => !removed.has(bare(f))), ...add]
}

export function applyPendingActions(rows: readonly MailMessage[]): MailMessage[] {
  const account = listScope()
  const folder = getState().activeFolder
  return rows.flatMap(row => {
    const change = running.get(runKey(account, folder, row.id))
    if (change === null) return []
    return change ? [{ ...row, flags: withFlags(row.flags || [], change) }] : [row]
  })
}

export function takeFlag(flags: string[], source: string[], flag: string): string[] {
  const values = source.filter(f => f === flag || f === flag.replace(/^\\/, ''))
  return withFlags(flags, { add: values, remove: [flag] })
}

export async function runMessageAction(id: string, action: MessageAction, hooks: ActionHooks): Promise<boolean> {
  const s = getState()
  const folder = s.activeFolder
  const account = listScope()
  const index = s.messages.findIndex((m) => m.id === id)
  const msg = s.messages[index]
  if (!msg) return false
  const key = runKey(account, folder, id)
  if (running.has(key)) return false

  const change = flagChange(msg, action)
  if (change && change.add.every((f) => hasFlag(msg, f)) && change.remove.every((f) => !hasFlag(msg, f))) return true

  running.set(key, change)
  const before = msg.flags || []
  const wasSelected = s.selectedMessageId === id
  const stillHere = () => getState().activeFolder === folder && listScope() === account

  try {
    if (change) {
      updateMessage(id, { flags: withFlags(before, change) })
      const saved = await MailAPI.setFlags(id, folder, change.add, change.remove)
      if (saved && saved.queued === true) hooks.notify(QUEUED_NOTE)
      hooks.changed()
      return true
    }

    const folders = s.folders
    deleteMessage(id)
    let note: string
    let moved: { folder?: string, uid?: number, trashed?: boolean, queued?: boolean }
    if (action === 'delete') {
      moved = await MailAPI.delete(id, folder)
      note = moved.trashed ? 'Moved to Trash' : 'Deleted permanently'
    } else if (action === 'archive') {
      moved = await MailAPI.moveToSpecial(id, folder, '\\Archive')
      note = `Archived to ${folderLabel(folders, moved.folder || '')}`
    } else if (action === 'junk') {
      moved = await MailAPI.moveToSpecial(id, folder, '\\Junk')
      note = 'Marked as junk'
    } else if (action === 'notJunk') {
      moved = await MailAPI.moveToSpecial(id, folder, '\\Inbox')
      note = 'Moved to Inbox'
    } else if (typeof action === 'object' && action.moveTo) {
      moved = await MailAPI.move(id, folder, action.moveTo)
      note = `Moved to ${folderLabel(folders, moved.folder || action.moveTo)}`
    } else {
      throw new Error(`Unknown action ${JSON.stringify(action)}`)
    }
    if (moved.queued === true) {
      hooks.notify(QUEUED_NOTE)
      hooks.changed()
      return true
    }
    if (moved.uid && moved.folder && moved.trashed !== false) hooks.notify(note, { uid: rowId(String(moved.uid), ownerOf(id)), from: moved.folder, to: folder })
    else hooks.notify(note)
    hooks.changed()
    return true
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      if (stillHere()) deleteMessage(id)
      hooks.notify('That message no longer exists on the server')
      hooks.changed()
      return false
    }
    if (stillHere()) {
      if (change) {
        const current = getState().messages.find(m => m.id === id)
        if (current) updateMessage(id, { flags: takeFlag(current.flags || [], before, change.add[0] ?? change.remove[0]) })
      } else {
        restoreMessage(msg, index)
        if (wasSelected) {
          selectMessage(id)
        }
      }
    }
    hooks.notify(`Could not ${describe(action)}: ${err instanceof Error ? err.message : String(err)}`)
    return false
  } finally {
    running.delete(key)
  }
}

function describe(action: MessageAction): string {
  if (typeof action === 'object') return 'move the message'
  return {
    read: 'mark the message as read', unread: 'mark the message as unread', toggleRead: 'change the read state',
    star: 'star the message', unstar: 'unstar the message', toggleStar: 'change the star',
    delete: 'delete the message', archive: 'archive the message', junk: 'mark the message as junk',
    notJunk: 'move the message to the Inbox'
  }[action]
}
