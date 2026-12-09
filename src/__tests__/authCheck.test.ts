import { describe, it, expect } from 'vitest'
import { authVerdict, displayNameSpoof, type AuthInfo } from '../lib/authCheck'
import { linearTime } from './linearTime'

const auth = (over: Partial<AuthInfo>): AuthInfo => ({ authservId: 'mx.mailhost.test', receivedBy: 'imap.mailhost.test', spf: '', dkim: [], dmarc: '', ...over })

describe('authVerdict', () => {
  it('dmarc=pass from the receiving server is verified', () => {
    expect(authVerdict(auth({ dmarc: 'pass' }), 'news@shop.test')).toEqual({ status: 'verified', reason: 'dmarc' })
  })
  it('a pass is only believed when the authserv-id is the receiving server: a sender-written header never shows verified', () => {
    expect(authVerdict(auth({ dmarc: 'pass', authservId: 'mx.evil.test' }), 'news@shop.test').status).toBeNull()
    expect(authVerdict(auth({ dmarc: 'pass', authservId: '' }), 'news@shop.test').status).toBeNull()
    expect(authVerdict(auth({ dmarc: 'pass', receivedBy: '' }), 'news@shop.test').status).toBeNull()
    expect(authVerdict(auth({ dmarc: 'pass', authservId: 'MX.MailHost.Test.' }), 'news@shop.test').status).toBe('verified')
  })
  it('dmarc=fail is a failure whoever wrote the header', () => {
    expect(authVerdict(auth({ dmarc: 'fail', dkim: [{ result: 'pass', domain: 'shop.test' }] }), 'news@shop.test')).toEqual({ status: 'failed', reason: 'dmarc' })
    expect(authVerdict(auth({ dmarc: 'fail', authservId: 'mx.other.test' }), 'news@shop.test')).toEqual({ status: 'failed', reason: 'dmarc' })
  })
  it('without a DMARC decision a dkim=pass counts only for the From domain', () => {
    expect(authVerdict(auth({ dkim: [{ result: 'pass', domain: 'mail.shop.test' }] }), 'News@Shop.Test')).toEqual({ status: 'verified', reason: 'dkim' })
    expect(authVerdict(auth({ dmarc: 'none', dkim: [{ result: 'fail', domain: 'shop.test' }, { result: 'pass', domain: 'shop.test' }] }), 'news@shop.test').status).toBe('verified')
    expect(authVerdict(auth({ dkim: [{ result: 'pass', domain: 'evil.test' }] }), 'news@shop.test').status).toBeNull()
    expect(authVerdict(auth({ dkim: [{ result: 'pass', domain: '' }] }), 'news@shop.test').status).toBeNull()
    expect(authVerdict(auth({ dmarc: 'temperror', dkim: [{ result: 'pass', domain: 'shop.test' }] }), 'news@shop.test').status).toBe('verified')
  })
  it('without a DMARC decision spf=fail or softfail and no dkim=pass is a failure', () => {
    expect(authVerdict(auth({ spf: 'fail' }), 'news@shop.test')).toEqual({ status: 'failed', reason: 'spf' })
    expect(authVerdict(auth({ spf: 'softfail', dkim: [{ result: 'fail', domain: 'shop.test' }] }), 'news@shop.test')).toEqual({ status: 'failed', reason: 'spf' })
    expect(authVerdict(auth({ spf: 'fail', dkim: [{ result: 'pass', domain: 'shop.test' }] }), 'news@shop.test').status).toBe('verified')
    expect(authVerdict(auth({ spf: 'fail', dkim: [{ result: 'pass', domain: 'evil.test' }] }), 'news@shop.test').status).toBeNull()
  })
  it('nothing to say without results', () => {
    expect(authVerdict(null, 'news@shop.test')).toEqual({ status: null, reason: null })
    expect(authVerdict(undefined, '')).toEqual({ status: null, reason: null })
    expect(authVerdict(auth({ spf: 'pass', dmarc: 'none' }), 'news@shop.test').status).toBeNull()
    expect(authVerdict(auth({ dkim: [{ result: 'pass', domain: 'shop.test' }] }), '').status).toBeNull()
  })
})

describe('displayNameSpoof', () => {
  it('finds an address in the display name that is not the real sender', () => {
    expect(displayNameSpoof('service@payments.test', 'x@evil.test')).toBe('service@payments.test')
    expect(displayNameSpoof('Payments (service@payments.test)', 'x@evil.test')).toBe('service@payments.test')
    expect(displayNameSpoof('"Support <help@bank.test>"', 'x@evil.test')).toBe('help@bank.test')
  })
  it('the real address in the name, plain names and broken input are fine', () => {
    expect(displayNameSpoof('Erika@Example.test', 'erika@example.test')).toBeNull()
    expect(displayNameSpoof('Erika Muster', 'erika@example.test')).toBeNull()
    expect(displayNameSpoof('Team @ Shop', 'news@shop.test')).toBeNull()
    expect(displayNameSpoof('a@b', 'news@shop.test')).toBeNull()
    expect(displayNameSpoof('', '')).toBeNull()
  })
  it('takes linear time in the name length', () => {
    for (const unit of ['a', 'a@', '@a.', ' a@b.c ']) {
      const t = linearTime((n) => { const name = unit.repeat(n); return () => displayNameSpoof(name, 'x@evil.test') })
      expect(t.ok, `${JSON.stringify(unit)}: ${t.detail}`).toBe(true)
    }
  })
})
