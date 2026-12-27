import { deliveryWarning, type OfflineAccount } from './offlineStatus'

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

const UNREACHABLE = /connection refused|host not found|timed out|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH/

function signInIssue(check: HealthCheck): HealthIssue {
  const smtp = check.field === 'smtp'
  const detail = check.error ?? ''
  const actions = [EDIT, CHECK]
  if (UNREACHABLE.test(detail)) return issue(smtp ? 'smtp' : 'imap', smtp ? 'The outgoing server cannot be reached' : 'The mail server cannot be reached', 'Check your internet connection and the server settings.', detail, actions)
  if (smtp) return issue('smtp', 'Sending does not work', 'Mail arrives, but the outgoing server does not let you sign in.', detail, actions)
  return issue('imap', 'Mail sign-in does not work', 'New mail does not arrive. Check the password and the server settings.', detail, actions)
}

export function healthIssues(locked: boolean, offline: OfflineAccount | undefined, check: HealthCheck | undefined): HealthIssue[] {
  if (locked) return [issue('locked', 'The stored password cannot be read', 'The key it was encrypted with is not available. Enter the password again, or make the key available and restart Leoposta.', '', [EDIT])]
  const out: HealthIssue[] = []
  if (check && !check.ok) out.push(signInIssue(check))
  if (!offline) return out
  const paused = offline.paused === 'user'
  const sync = paused ? [] : [SYNC]
  if (paused) out.push(issue('paused', 'Copying is paused', 'New mail, calendars and contacts are not copied to this computer.', '', [{ id: 'resume', label: 'Resume' }]))
  if (offline.paused === 'low-disk') out.push(issue('disk', 'Not enough disk space', 'Mail is not copied to this computer. Free some space, then sync.', '', [SYNC]))
  if (offline.state === 'error') out.push(issue('sync', 'Mail is not being copied', 'What you see offline may be out of date.', offline.error, sync))
  else if (offline.failed.length) out.push(issue('folders', 'Some folders are not copied', 'What you see offline in these folders may be out of date.', offline.failed.map((f) => `${f.folder}: ${f.error}`).join('; '), sync))
  const dav = offline.dav
  if (dav.state === 'error' || dav.failed.length) out.push(issue('dav', 'Calendars and contacts do not sync', 'Events and contacts may be out of date.', dav.error, [...sync, EDIT]))
  const failed = offline.changes.failed
  const warning = offline.changes.failedList.find(deliveryWarning)
  if (warning) out.push(issue('changes', 'Delivery needs attention', 'The server accepted the message. Check the details before sending again.', warning.error, [{ id: 'offline', label: 'Show Changes' }, { id: 'dismiss', label: 'Dismiss' }]))
  else if (failed > 0) out.push(issue('changes', `${failed} ${failed === 1 ? 'change' : 'changes'} could not be sent`, 'The server did not take something you did while offline.', offline.changes.failedList[0]?.error ?? '', [{ id: 'offline', label: 'Show Changes' }, { id: 'dismiss', label: 'Dismiss' }]))
  return out
}

export const isSyncing = (offline: OfflineAccount | undefined) => !!offline && (offline.state === 'syncing' || offline.dav.state === 'syncing')
