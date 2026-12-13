import { describe, it, expect } from 'vitest'
import { scopeOf, scopeHint, withFolder, isInbox, type OfflineAccount } from '../lib/offlineStatus'

describe('offline scope helpers', () => {
  it('defaults to everything when the server sent no scope', () => {
    expect(scopeOf({} as OfflineAccount)).toEqual({ scope: 'all', skip: [] })
    expect(scopeOf({ scope: { scope: '3m', skip: ['Archive'] } } as OfflineAccount)).toEqual({ scope: '3m', skip: ['Archive'] })
  })

  it('says nothing for the default and explains what is removed from the copy otherwise', () => {
    expect(scopeHint({ scope: 'all', skip: [] })).toBe('')
    expect(scopeHint({ scope: '12m', skip: [] })).toBe('Mail older than 12 months is not kept on this computer. It stays on the mail server, and is removed from the copy at the next sync.')
    expect(scopeHint({ scope: 'all', skip: ['A'] })).toContain('1 folder is not copied')
    expect(scopeHint({ scope: '3m', skip: ['A', 'B'] })).toContain('Mail older than 3 months is not kept on this computer. 2 folders are not copied')
  })

  it('adds and removes a folder in the skip list, sorted, and never skips INBOX', () => {
    expect(withFolder([], 'Trash', false)).toEqual(['Trash'])
    expect(withFolder(['Trash'], 'Archive', false)).toEqual(['Archive', 'Trash'])
    expect(withFolder(['Archive', 'Trash'], 'Archive', true)).toEqual(['Trash'])
    expect(withFolder(['Trash'], 'Trash', false)).toEqual(['Trash'])
    expect(withFolder([], 'INBOX', false)).toEqual([])
    expect(isInbox('inbox')).toBe(true)
    expect(isInbox('INBOX.Sub')).toBe(false)
  })
})
