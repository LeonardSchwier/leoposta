import { describe, it, expect } from 'vitest'
import contract from '../../docs/contracts/account-status.json'
import { healthIssues } from '../lib/health'
import type { OfflineAccount } from '../lib/offlineStatus'

const offline = (over: Partial<OfflineAccount> = {}): OfflineAccount => ({
  email: 'erika@example.test', state: 'idle', paused: '', folders: 1, messages: 0, bodies: 0, bytes: 0,
  usage: { mail: 0, index: 0, dav: 0, total: 0, estimate: 0, tooLarge: 0, folders: [] }, messageLimit: 1, failed: [], done: true, lastRun: null, error: '',
  dav: { state: 'idle', calendars: 0, events: 0, books: 0, contacts: 0, failed: [], error: '' },
  changes: { pending: 0, failed: 0, failedList: [] }, ...over,
})
const found = (...args: Parameters<typeof healthIssues>) => healthIssues(...args).map((i) => `${i.id}:${i.actions.map((a) => a.id).join(',')}`)

describe('healthIssues', () => {
  it.each(contract.checks)('reports only the shared $unavailable issue and its retry', ({ unavailable, linuxIssue, canRetry }) => {
    const status = offline()
    if (unavailable === 'dav') status.dav.state = 'error'
    const check = unavailable === 'dav' ? { ok: true } : { ok: false, field: unavailable, error: 'connect ECONNREFUSED' }
    const issues = healthIssues(false, status, check)
    expect(issues.map(issue => issue.id)).toEqual([linuxIssue])
    expect(issues[0].actions.some(action => action.id === (unavailable === 'dav' ? 'sync' : 'check'))).toBe(canRetry)
  })

  it('finds nothing on a working account', () => {
    expect(found(false, offline(), { ok: true })).toEqual([])
    expect(found(false, undefined, undefined)).toEqual([])
  })

  it('reports only the locked password while the keyring is locked', () => {
    expect(found(true, offline({ state: 'error' }), { ok: false, field: 'locked' })).toEqual(['locked:edit'])
  })

  it('tells a refused mail sign-in from a refused send', () => {
    expect(found(false, undefined, { ok: false, field: 'imap', error: 'no' })).toEqual(['imap:edit,check'])
    expect(found(false, undefined, { ok: false, field: 'smtp', error: 'no' })).toEqual(['smtp:edit,check'])
  })

  it('does not blame the password when the server cannot be reached', () => {
    expect(healthIssues(false, undefined, { ok: false, field: 'imap', error: 'IMAP login failed: host not found' })[0].title).toBe('The mail server cannot be reached')
    expect(healthIssues(false, undefined, { ok: false, field: 'smtp', error: 'SMTP login failed: connect ECONNREFUSED' })[0].title).toBe('The outgoing server cannot be reached')
  })

  it('offers no Sync Now while the account is paused', () => {
    expect(found(false, offline({ paused: 'user', state: 'error' }), undefined)).toEqual(['paused:resume', 'sync:'])
  })

  it('reports stopped copying, calendars and changes with their repairs', () => {
    const broken = offline({ state: 'error', error: 'lost', dav: { ...offline().dav, state: 'error', error: 'gone' }, changes: { pending: 0, failed: 2, failedList: [] } })
    expect(found(false, broken, { ok: true })).toEqual(['sync:sync', 'dav:sync,edit', 'changes:offline,dismiss'])
    expect(healthIssues(false, broken, undefined)[2].title).toBe('2 changes could not be sent')
  })

  it('offers Resume and no Sync Now for a paused account', () => {
    expect(found(false, offline({ paused: 'user', dav: { ...offline().dav, state: 'error' } }), undefined)).toEqual(['paused:resume', 'dav:edit'])
  })

  it('reports a full disk and folders that failed', () => {
    expect(found(false, offline({ paused: 'low-disk', failed: [{ folder: 'Archive', error: 'x' }] }), undefined)).toEqual(['disk:sync', 'folders:sync'])
  })
})

it('distinguishes partial delivery from an unsent change', () => {
  const change = { kind: 'send', folder: 'Outbox', uid: 0, error: 'Sent, but the server refused two@example.test' }
  const state = offline({ changes: { pending: 0, failed: 1, failedList: [change] } })
  expect(healthIssues(false, state, undefined)[0].title).toBe('Delivery needs attention')
})
