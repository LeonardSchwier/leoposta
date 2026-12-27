import { describe, it, expect } from 'vitest'
import { newFailureNotice, type OfflineStatus, type OfflineChange } from '../lib/offlineStatus'

const status = (failedList: OfflineChange[], email = 'erika@example.test'): OfflineStatus => ({
  accounts: [{ email, changes: { pending: 0, failed: failedList.length, failedList } } as unknown as OfflineStatus['accounts'][number]],
})
const change = (extra: Partial<OfflineChange> = {}): OfflineChange => ({ kind: 'flags', folder: 'INBOX', uid: 7, error: 'The message is no longer on the server', ...extra })

describe('newFailureNotice', () => {
  it('is empty without a status or failures', () => {
    expect(newFailureNotice(new Set(), null)).toBe('')
    expect(newFailureNotice(new Set(), status([]))).toBe('')
  })

  it('names the change, the folder and the reason of one failure', () => {
    expect(newFailureNotice(new Set(), status([change()]))).toBe('Mark or star a message in INBOX could not be sent: The message is no longer on the server')
  })

  it('leaves out the folder when there is none and falls back to the kind', () => {
    expect(newFailureNotice(new Set(), status([change({ kind: 'send', folder: '', error: 'Refused' })]))).toBe('Send a message could not be sent: Refused')
    expect(newFailureNotice(new Set(), status([change({ kind: 'mystery', folder: '' })]))).toContain('mystery could not be sent')
  })

  it('says it once: the same failures in the next status are not announced again', () => {
    const seen = new Set<string>()
    const first = status([change()])
    expect(newFailureNotice(seen, first)).not.toBe('')
    expect(newFailureNotice(seen, first)).toBe('')
  })

  it('announces only the failure that is new', () => {
    const seen = new Set<string>()
    newFailureNotice(seen, status([change()]))
    expect(newFailureNotice(seen, status([change(), change({ kind: 'move', uid: 8, error: 'Folder gone' })]))).toBe('Move a message in INBOX could not be sent: Folder gone')
  })

  it('counts identical failures separately and sums several new ones', () => {
    const seen = new Set<string>()
    expect(newFailureNotice(seen, status([change(), change()]))).toMatch(/^2 changes could not be sent\. Mark or star a message in INBOX: /)
    expect(newFailureNotice(seen, status([change(), change(), change()]))).toContain('could not be sent: ')
  })

  it('does not announce again after a failure was dismissed and the list is empty', () => {
    const seen = new Set<string>()
    newFailureNotice(seen, status([change()]))
    expect(newFailureNotice(seen, status([]))).toBe('')
    expect(newFailureNotice(seen, status([change()]))).toBe('')
  })

  it('tells accounts apart', () => {
    const seen = new Set<string>()
    newFailureNotice(seen, status([change()]))
    expect(newFailureNotice(seen, status([change()], 'max@example.test'))).not.toBe('')
  })
})

it('never tells the user to treat accepted SMTP delivery as unsent', () => {
  const error = 'Sent, but the server refused refused-copy@example.test'
  expect(newFailureNotice(new Set(), status([change({ kind: 'send', folder: 'Outbox', error })]))).toBe(error)
})
