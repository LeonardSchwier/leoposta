import type { OfflineAccount } from './offlineStatus'

export type HealthAction = 'check' | 'edit' | 'sync' | 'resume' | 'offline' | 'dismiss'

export interface HealthCheck { ok: boolean, field?: string | null, error?: string }

export interface HealthIssue {
  id: string
  title: string
  meaning: string
  detail: string
  actions: { id: HealthAction, label: string }[]
}

const CHECK = { id: 'check', label: 'Check Again' } as const
const EDIT = { id: 'edit', label: 'Account Settings' } as const
const SYNC = { id: 'sync', label: 'Sync Now' } as const

const issue = (id: string, title: string, meaning: string, detail: string, actions: HealthIssue['actions']): HealthIssue => ({ id, title, meaning, detail, actions })

export function healthIssues(locked: boolean, offline: OfflineAccount | undefined, check: HealthCheck | undefined): HealthIssue[] {
  if (locked) return [issue('locked', 'The password is locked', 'Mail cannot be read or sent until your keyring is unlocked. Unlock it, then check again.', '', [CHECK])]
  const out: HealthIssue[] = []
  const refused = check && !check.ok
  if (refused && check.field === 'smtp') out.push(issue('smtp', 'Sending does not work', 'Mail arrives, but the outgoing server does not let you sign in.', check.error ?? '', [EDIT, CHECK]))
  else if (refused) out.push(issue('imap', 'Mail sign-in does not work', 'New mail does not arrive. Check the password and the server settings.', check.error ?? '', [EDIT, CHECK]))
  if (!offline) return out
  const paused = offline.paused === 'user'
  if (paused) out.push(issue('paused', 'Copying is paused', 'New mail, calendars and contacts are not copied to this computer.', '', [{ id: 'resume', label: 'Resume' }]))
  if (offline.paused === 'low-disk') out.push(issue('disk', 'Not enough disk space', 'Mail is not copied to this computer. Free some space, then sync.', '', [SYNC]))
  if (offline.state === 'error') out.push(issue('sync', 'Mail is not being copied', 'What you see offline may be out of date.', offline.error, [SYNC]))
  else if (offline.failed.length) out.push(issue('folders', 'Some folders are not copied', 'What you see offline in these folders may be out of date.', offline.failed.map((f) => `${f.folder}: ${f.error}`).join('; '), [SYNC]))
  const dav = offline.dav
  if (dav.state === 'error' || dav.failed.length) out.push(issue('dav', 'Calendars and contacts do not sync', 'Events and contacts may be out of date.', dav.error, paused ? [EDIT] : [SYNC, EDIT]))
  const failed = offline.changes.failed
  if (failed > 0) out.push(issue('changes', `${failed} ${failed === 1 ? 'change' : 'changes'} could not be sent`, 'The server did not take something you did while offline.', offline.changes.failedList[0]?.error ?? '', [{ id: 'offline', label: 'Show Changes' }, { id: 'dismiss', label: 'Dismiss' }]))
  return out
}
