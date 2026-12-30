import { describe, it, expect } from 'vitest'
import { buildSettingsFile, parseSettingsFile } from '../lib/settingsFile'

const account = {
  id: '1', name: 'Erika', email: 'erika@example.test', imapHost: 'imap.example.test', imapPort: 993, imapTls: true,
  smtpHost: 'smtp.example.test', smtpPort: 465, smtpTls: true, imapUser: 'erika', smtpUser: 'erika', davUrl: '', davUser: '',
  signature: { enabled: true, text: 'Erika', position: 'standard' as const },
}
const data = {
  preferences: { undoSendSeconds: 10, downloadDir: '/home/erika/Secret', linkProtection: false },
  rules: [{ id: 'r', name: 'n' }],
  notifications: { enabled: true, folders: { 'erika@example.test': ['INBOX'] } },
  accounts: [{ ...account, imapPass: 'hunter2', smtpPass: 'hunter2', davPass: 'hunter2', davPlainOk: 'http://x', passwordLocked: true }],
  defaults: { 'erika@example.test': { calendar: '/c/', addressBook: '/a/' } },
}

describe('settings file', () => {
  it('holds no password, no download folder and no account id', () => {
    const text = buildSettingsFile(data, new Date(Date.UTC(2026, 0, 1)))
    for (const secret of ['hunter2', 'Secret', 'davPlainOk', 'passwordLocked', '"id":"1"']) expect(text).not.toContain(secret)
  })

  it('reads back what it wrote', () => {
    const read = parseSettingsFile(buildSettingsFile(data, new Date()))
    expect(read.preferences).toEqual({ undoSendSeconds: 10, linkProtection: false })
    expect(read.accounts[0]).toMatchObject({ aliases: [], catchAll: '' })
    expect(read.rules).toEqual(data.rules)
    expect(read.notifications).toEqual(data.notifications)
    expect(read.accounts[0]).toMatchObject({ email: 'erika@example.test', imapUser: 'erika', imapPort: 993, calendar: '/c/', addressBook: '/a/', signature: account.signature })
  })

  it('strips a password inside the address book URL and lists an account once', () => {
    const text = buildSettingsFile({ ...data, accounts: [{ ...account, davUrl: 'https://erika:hunter2@dav.example.test/' }] }, new Date())
    expect(text).not.toContain('hunter2')
    const twice = parseSettingsFile(JSON.stringify({ format: 'leoposta-settings', version: 1, accounts: [account, { ...account, email: 'ERIKA@example.test' }] }))
    expect(twice.accounts).toHaveLength(1)
  })

  it('refuses other files with a reason', () => {
    for (const [text, reason] of [['nonsense', /not a Leoposta settings file/], ['[]', /not a Leoposta settings file/], ['{"format":"leoposta-settings","version":2}', /newer version/], [`"${'x'.repeat(5_100_000)}"`, /too large/]] as const) {
      expect(() => parseSettingsFile(text)).toThrow(reason)
    }
  })

  it('drops entries of the wrong shape and ignores a download folder or unknown keys', () => {
    const read = parseSettingsFile(JSON.stringify({
      format: 'leoposta-settings', version: 1,
      preferences: { downloadDir: '/tmp', undoSendSeconds: 5 },
      rules: 'x', notifications: { enabled: 'yes' },
      accounts: [null, { email: 'no-at' }, { email: 'ben@example.test', imapPort: 'x', signature: 7, imapPass: 'p' }],
    }))
    expect(read.preferences).toEqual({ undoSendSeconds: 5 })
    expect(read.rules).toBeNull()
    expect(read.notifications).toBeNull()
    expect(read.accounts).toHaveLength(1)
    expect(read.accounts[0]).toMatchObject({ email: 'ben@example.test', imapPort: 993, smtpPort: 465, signature: null })
    expect(read.accounts[0]).not.toHaveProperty('imapPass')
  })
})

it('distinguishes omitted sender settings from a request to clear them', () => {
  const parsed = parseSettingsFile(JSON.stringify({ format: 'leoposta-settings', version: 1, accounts: [
    { email: 'one@example.test', aliases: [], catchAll: '' },
    { email: 'two@example.test' }
  ] }))
  expect(parsed.accounts[0]).toMatchObject({ aliases: [], catchAll: '' })
  expect(parsed.accounts[1].aliases).toBeUndefined()
  expect(parsed.accounts[1].catchAll).toBeUndefined()
})

it('rejects invalid sender entries instead of clearing a working list', () => {
  for (const aliases of [[{ name: 'Work' }], [null], [{ email: 'two@example.test' }, { email: 'TWO@example.test' }], [{ email: 'ok@example.test' }, { email: 'bad' }], '']) {
    const file = { format: 'leoposta-settings', version: 1, accounts: [{ email: 'new@example.test', aliases }] }
    expect(() => parseSettingsFile(JSON.stringify(file))).toThrow(/sender addresses/)
  }
})
