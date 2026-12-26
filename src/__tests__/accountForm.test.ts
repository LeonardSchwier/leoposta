import { describe, it, expect } from 'vitest'
import { accountSavePayload, type AccountFormValues } from '../lib/accountForm'

const base: AccountFormValues = {
  editing: true, name: 'Me', email: 'me@example.test',
  imapHost: 'imap.example.test', imapPort: '143', imapTls: false,
  smtpHost: 'smtp.example.test', smtpPort: '587', smtpTls: false,
  davUrl: '', davUser: '', davPass: '', password: '',
  signature: { enabled: true, text: 'Gruß', position: 'after_quote' }
}

describe('accountSavePayload', () => {
  it('sends an emptied DAV URL/user as "" so the server clears them (JSON drops undefined)', () => {
    const body = JSON.parse(JSON.stringify(accountSavePayload(base)))
    expect(body.davUrl).toBe('')
    expect(body.davUser).toBe('')
  })
  it('asks the server to verify the login before saving', () => {
    expect(accountSavePayload(base).verify).toBe(true)
  })
  it('omits passwords that were not typed (edit keeps them) and sends typed ones', () => {
    const p = accountSavePayload(base)
    expect('imapPass' in p || 'smtpPass' in p || 'davPass' in p).toBe(false)
    const q = accountSavePayload({ ...base, password: 'pw', davPass: 'dp' })
    expect([q.imapPass, q.smtpPass, q.davPass]).toEqual(['pw', 'pw', 'dp'])
  })
  it('keeps ports, TLS toggles and the signature', () => {
    const p = accountSavePayload(base)
    expect([p.imapPort, p.imapTls, p.smtpPort, p.smtpTls]).toEqual([143, false, 587, false])
    expect(p.signature).toEqual(base.signature)
  })
  it('editing leaves the stored IMAP and SMTP user names alone; a new account logs in with its address', () => {
    const edit = accountSavePayload(base)
    expect('imapUser' in edit || 'smtpUser' in edit).toBe(false)
    const add = accountSavePayload({ ...base, editing: false })
    expect([add.imapUser, add.smtpUser]).toEqual(['me@example.test', 'me@example.test'])
  })
})

describe('login name from the settings lookup', () => {
  const values = { editing: false, name: '', email: 'erika@own.test', imapHost: 'a', imapPort: '993', imapTls: true, smtpHost: 'b', smtpPort: '465', smtpTls: true, davUrl: '', davUser: '', davPass: '', password: 'x', signature: { enabled: false, text: '', position: 'standard' as const } }

  it('is used for both servers, and the address without one', () => {
    expect(accountSavePayload({ ...values, loginName: ' erika ' })).toMatchObject({ imapUser: 'erika', smtpUser: 'erika' })
    expect(accountSavePayload({ ...values, loginName: '' })).toMatchObject({ imapUser: 'erika@own.test', smtpUser: 'erika@own.test' })
  })
})
