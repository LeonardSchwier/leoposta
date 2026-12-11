import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getState, setMessages, setFolders, type MailMessage } from '../store'

const msg = (id: string, subject = id): MailMessage => ({ id, from: 'a', to: [], subject, body: '', date: '2026-11-01T00:00:00Z', flags: [], folder: 'INBOX', headers: {} })

describe('the store never holds two entries with the same id', () => {
  let report: ReturnType<typeof vi.spyOn>
  beforeEach(() => { report = vi.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => report.mockRestore())

  it('keeps the first message of an id, in order, and reports the duplicate', () => {
    setMessages([msg('1', 'first'), msg('2'), msg('1', 'again'), msg('3')])
    expect(getState().messages.map((m) => [m.id, m.subject])).toEqual([['1', 'first'], ['2', '2'], ['3', '3']])
    expect(report).toHaveBeenCalledTimes(1)
    expect(String(report.mock.calls[0][0])).toContain('duplicate message ids: 1 (INBOX)')
    expect(String(report.mock.calls[0][0])).toContain('from unknown')
  })

  it('says where a duplicate came from', () => {
    setMessages([msg('1'), msg('1')], 'list refresh')
    expect(String(report.mock.calls[0][0])).toContain('from list refresh')
  })

  it('does not report or copy a list that is already unique', () => {
    const list = [msg('1'), msg('2')]
    setMessages(list)
    expect(getState().messages).toBe(list)
    expect(report).not.toHaveBeenCalled()
  })

  it('does the same for folders', () => {
    setFolders([{ id: 'INBOX', name: 'INBOX' }, { id: 'INBOX.Sub', name: 'Sub', parentId: 'INBOX' }, { id: 'INBOX', name: 'INBOX' }])
    expect(getState().folders.map((f) => f.id)).toEqual(['INBOX', 'INBOX.Sub'])
    expect(report).toHaveBeenCalledTimes(1)
  })
})
