import { describe, it, expect } from 'vitest'
import { replySender, senderOptions, parseAliases, aliasText } from '../lib/sender'

const acct = { email: 'erika@example.test', aliases: [{ email: 'shop@example.test', name: 'Muster Shop' }], catchAll: 'muster.example' }

describe('sender addresses', () => {
  it('answers from the address the mail was sent to', () => {
    expect(replySender(acct, { from: 'bob@example.test', to: ['Shop <shop@example.test>'] })).toBe('shop@example.test')
    expect(replySender(acct, { from: 'bob@example.test', to: ['eve@example.test'], cc: ['news@muster.example'] })).toBe('news@muster.example')
  })
  it('keeps the account address when it was addressed too, or nothing matches', () => {
    expect(replySender(acct, { from: 'bob@example.test', to: ['shop@example.test', 'erika@example.test'] })).toBe('')
    expect(replySender(acct, { from: 'bob@example.test', to: ['eve@example.test'] })).toBe('')
  })
  it('never takes a stranger of the catch-all domain as the sender', () => {
    expect(replySender(acct, { fromAddress: 'bob@muster.example', to: ['info@muster.example'], folder: 'INBOX' })).toBe('info@muster.example')
    expect(replySender(acct, { fromAddress: 'news@muster.example', to: ['bob@example.test'], folder: 'INBOX.Sent' })).toBe('news@muster.example')
  })
  it('uses the special-use mailbox for catch-all senders', () => {
    const folders = [{ id: 'INBOX.Gesendet', name: 'Gesendet', specialUse: '\\Sent' }]
    const msg = { fromAddress: 'news@muster.example', to: ['bob@example.test'], folder: 'INBOX.Gesendet' }
    expect(replySender(acct, msg, folders)).toBe('news@muster.example')
    expect(replySender(acct, { ...msg, folder: 'Sentimental' }, folders)).toBe('')
    expect(replySender(acct, { ...msg, folder: 'Sent' }, [...folders, { id: 'Sent', name: 'Sent' }])).toBe('')
  })
  it('uses the server fallback names only when the server has no special-use Sent mailbox', () => {
    for (const name of ['Sent', 'Sent items', 'Sent Messages', 'Gesendet', 'Gesendete Objekte']) {
      const folder = 'INBOX.' + name
      const msg = { fromAddress: 'news@muster.example', to: ['bob@example.test'], folder }
      expect(replySender(acct, msg, [{ id: folder, name }])).toBe('news@muster.example')
    }
  })
  it('follows up from the address an own mail was sent from', () => {
    expect(replySender(acct, { fromAddress: 'shop@example.test', to: ['bob@example.test'] })).toBe('shop@example.test')
  })
  it('lists each address once and offers a foreign one never', () => {
    expect(senderOptions(acct, 'news@muster.example')).toEqual(['erika@example.test', 'shop@example.test', 'news@muster.example'])
    expect(senderOptions(acct, 'bob@example.test')).toEqual(['erika@example.test', 'shop@example.test'])
  })
  it('reads and writes the address lines', () => {
    const list = parseAliases('"Muster Shop" <shop@example.test>\n\n news@example.test ')
    expect(list).toEqual([{ name: 'Muster Shop', email: 'shop@example.test' }, { name: '', email: 'news@example.test' }])
    expect(aliasText(list)).toBe('Muster Shop <shop@example.test>\nnews@example.test')
  })
})

it('matches recipients and offers senders across multiple catch-all domains', () => {
  const account = { ...acct, catchAll: 'first.test\nsecond.test' }
  expect(replySender(account, { to: ['one@first.test'] })).toBe('one@first.test')
  expect(replySender(account, { cc: ['two@SECOND.test'] })).toBe('two@SECOND.test')
  expect(senderOptions(account, 'two@second.test')).toContain('two@second.test')
  expect(replySender(account, { to: ['three@sub.second.test'] })).toBe('')
})
