import { describe, it, expect } from 'vitest'
import { notificationsFor, createNewMailNotifier, type NewMailEvent, type NotifyDeps } from '../lib/newMailNotify'

const event = (count: number, subjects: string[]): NewMailEvent => ({
  account: 'erika@example.test', folder: 'INBOX', count,
  messages: subjects.map((subject, i) => ({ uid: i + 1, from: 'Anna', subject }))
})

describe('notificationsFor', () => {
  it('one notification per message, sender as title and subject as body', () => {
    expect(notificationsFor(event(2, ['a', '']))).toEqual([
      { title: 'Anna', body: 'a', tag: 'erika@example.test/INBOX/1' },
      { title: 'Anna', body: '(no subject)', tag: 'erika@example.test/INBOX/2' }
    ])
  })

  it('gives one summary for more than three', () => {
    expect(notificationsFor(event(5, ['c', 'd', 'e']))).toEqual([
      { title: '5 new messages', body: 'erika@example.test', tag: 'erika@example.test/INBOX/3' }
    ])
  })
})

function setup(overrides: Partial<NotifyDeps> = {}) {
  const shown: string[] = []
  const opened: string[] = []
  const streams: { closed: boolean, emit: (e: NewMailEvent) => void }[] = []
  const deps: NotifyDeps = {
    openStream: (onEvent) => {
      const stream = { closed: false, emit: onEvent }
      streams.push(stream)
      return () => { stream.closed = true }
    },
    show: (n, onClick) => { shown.push(n.title + ': ' + n.body); onClick() },
    open: (account, folder) => { opened.push(`${account} ${folder}`) },
    ...overrides
  }
  return { notifier: createNewMailNotifier(deps), shown, opened, streams }
}

describe('createNewMailNotifier', () => {
  it('listens only while enabled, and once', () => {
    const { notifier, streams } = setup()
    notifier.apply(false)
    expect(streams).toHaveLength(0)
    notifier.apply(true)
    notifier.apply(true)
    expect(streams).toHaveLength(1)
    notifier.apply(false)
    expect(streams[0].closed).toBe(true)
  })

  it('shows what arrives and opens the account and folder on click', () => {
    const { notifier, streams, shown, opened } = setup()
    notifier.apply(true)
    streams[0].emit(event(1, ['hello']))
    expect(shown).toEqual(['Anna: hello'])
    expect(opened).toEqual(['erika@example.test INBOX'])
  })

  it('shows nothing that arrives after it was switched off', () => {
    const { notifier, streams, shown } = setup()
    notifier.apply(true)
    notifier.apply(false)
    streams[0].emit(event(1, ['late']))
    expect(shown).toEqual([])
  })
})
