import { describe, it, expect } from 'vitest'
import { loadInboxes, visibleMessages, hasMoreMessages, syncSources, inboxProblems, type FetchInbox } from '../lib/unifiedInbox'
import { accountColor } from '../lib/accountColor'
import type { MailMessage } from '../store'

const A = 'erika@example.test'
const B = 'max@example.test'
const accounts = [{ email: A }, { email: B }]
const on = (id: string, day: number): MailMessage => ({ id, from: 'Erika Muster', to: [], subject: `Subject ${id}`, body: '', date: new Date(Date.UTC(2026, 0, day)).toISOString(), flags: [], folder: 'INBOX', headers: {} })
const boxes: Record<string, ReturnType<typeof on>[]> = { [A]: [on('4', 20), on('3', 18), on('2', 4), on('1', 2)], [B]: [on('2', 19), on('1', 10)] }
const paged: FetchInbox = async (email, offset) => ({ messages: boxes[email].slice(offset, offset + 2), total: boxes[email].length })
const ids = (list: { id: string }[]) => list.map((m) => m.id)

describe('the unified inbox', () => {
  it('merges newest first, holds back what an unloaded page could precede, and pages only the limiting account', async () => {
    const first = await loadInboxes(accounts, [], 'first', paged)
    expect(ids(visibleMessages(first.sources))).toEqual([`4~${A}`, `2~${B}`, `3~${A}`])
    expect(hasMoreMessages(first.sources)).toBe(true)
    const asked: string[] = []
    const next = await loadInboxes(accounts, first.sources, 'next', (email, offset) => { asked.push(`${email} ${offset}`); return paged(email, offset) })
    expect(asked).toEqual([`${A} 2`])
    expect(ids(visibleMessages(next.sources))).toEqual([`4~${A}`, `2~${B}`, `3~${A}`, `1~${B}`, `2~${A}`, `1~${A}`])
    expect(hasMoreMessages(next.sources)).toBe(false)
  })

  it('includes a locked account when the local copy can answer', async () => {
    const result = await loadInboxes([{ email: A, passwordLocked: true, cachedMail: true }], [], 'first',
      async (email, offset) => ({ ...await paged(email, offset), offline: true }))
    expect(ids(visibleMessages(result.sources))).toEqual([`4~${A}`, `3~${A}`])
    expect(result.sources[0].offline).toBe(true)
    expect(inboxProblems(result.sources)).toBe('')
  })

  it('names a failing or locked account and still shows the others', async () => {
    const result = await loadInboxes([{ email: A }, { email: B }, { email: 'locked@example.test', passwordLocked: true }], [], 'first', async (email, offset) => {
      if (email === A) throw new Error('refused')
      return paged(email, offset)
    })
    expect(ids(visibleMessages(result.sources))).toEqual([`2~${B}`, `1~${B}`])
    expect(inboxProblems(result.sources)).toBe(`Could not load ${A}: refused · Could not load locked@example.test: the password is locked`)
  })

  it('forgets a removed message so that the next page starts at the right place', async () => {
    const { sources } = await loadInboxes(accounts, [], 'first', paged)
    const shown = visibleMessages(sources)
    const synced = syncSources(sources, new Set(ids(shown)), shown.slice(1))
    expect(ids(synced[0].messages)).toEqual([`3~${A}`])
    expect(synced[0].total).toBe(3)
  })

  it('keeps what the server says now for rows already shown, and still drops removed ones', async () => {
    const { sources } = await loadInboxes(accounts, [], 'first', paged)
    const shown = visibleMessages(sources)
    const current = shown.slice(1).map((m) => ({ ...m, flags: [] as string[] }))
    const fresh = sources.map((s) => ({ ...s, messages: s.messages.map((m) => ({ ...m, flags: ['\\Seen'] })) }))
    const synced = syncSources(fresh, new Set(ids(shown)), current, true)
    expect(ids(synced[0].messages)).toEqual([`3~${A}`])
    expect(synced[0].messages[0].flags).toEqual(['\\Seen'])
  })

  it('gives each account its chosen colour or one by position', () => {
    const list = [{ email: A }, { email: B, color: 'pink' }]
    expect([accountColor(list, A), accountColor(list, B)]).toEqual(['var(--account-blue)', 'var(--account-pink)'])
  })
})

it('a failed source retains its rows and warning but cannot block healthy older mail', async () => {
  const { sources } = await loadInboxes(accounts, [], 'first', paged)
  const next = await loadInboxes(accounts, sources, 'next', async () => { throw new Error('offline') })
  expect(inboxProblems(next.sources)).toContain(A)
  expect(ids(visibleMessages(next.sources))).toEqual([`4~${A}`, `2~${B}`, `3~${A}`, `1~${B}`])
  expect(hasMoreMessages(next.sources)).toBe(false)
  const retry = await loadInboxes(accounts, next.sources, 'refresh', paged)
  expect(inboxProblems(retry.sources)).toBe('')
  expect(hasMoreMessages(retry.sources)).toBe(true)
})
