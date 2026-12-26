import { describe, it, expect } from 'vitest'
import { withoutLookup } from '../lib/lookedUpServers'

const set = (name: string, port: string) => ({ imapHost: `in.${name}`, imapPort: port, imapTls: true, smtpHost: `out.${name}`, smtpPort: port, smtpTls: false })

describe('withoutLookup', () => {
  it('takes back the looked-up servers, also when only their port was changed', () => {
    expect(withoutLookup({ ...set('found.test', '993'), imapPort: '1' }, set('found.test', '993'), set('before.test', '2'))).toEqual(set('before.test', '2'))
  })

  it('keeps a host the user typed', () => {
    const current = { ...set('found.test', '993'), imapHost: 'typed.test' }
    expect(withoutLookup(current, set('found.test', '993'), set('before.test', '2'))).toMatchObject({ imapHost: 'typed.test', imapPort: '993', smtpHost: 'out.before.test' })
  })
})
