import { describe, it, expect } from 'vitest'
import { cleanUrl, analyzeLink, registrableDomain } from '../lib/cleanUrl'

describe('cleanUrl', () => {
  it('drops tracking parameters and keeps the rest in order', () => {
    expect(cleanUrl('https://shop.example.test/p?id=7&utm_source=nl&utm_medium=mail&color=red&fbclid=abc'))
      .toBe('https://shop.example.test/p?id=7&color=red')
    expect(cleanUrl('https://shop.example.test/?gclid=1&mc_eid=2&_hsenc=3&mkt_tok=4')).toBe('https://shop.example.test/')
    expect(cleanUrl('https://shop.example.test/a#utm_source=x')).toBe('https://shop.example.test/a#utm_source=x')
  })
  it('leaves what it cannot parse or need not change alone', () => {
    expect(cleanUrl('https://shop.example.test/p?id=7')).toBe('https://shop.example.test/p?id=7')
    expect(cleanUrl('not a url')).toBe('not a url')
  })
})

describe('registrableDomain', () => {
  it('takes the last two labels, three under known two-level suffixes', () => {
    expect(registrableDomain('mail.shop.example.test')).toBe('example.test')
    expect(registrableDomain('www.bank.co.uk')).toBe('bank.co.uk')
    expect(registrableDomain('a.b.example.com.au')).toBe('example.com.au')
    expect(registrableDomain('192.0.2.7')).toBe('192.0.2.7')
  })
})

describe('analyzeLink', () => {
  it('a plain link has no warnings and shows its host', () => {
    const a = analyzeLink('https://www.shop.example.test/p?id=7&utm_source=x', 'Shop now')
    expect(a.host).toBe('www.shop.example.test')
    expect(a.domain).toBe('example.test')
    expect(a.url).toBe('https://www.shop.example.test/p?id=7')
    expect(a.warnings).toEqual([])
  })
  it('text that shows another site than the link goes to', () => {
    expect(analyzeLink('https://evil.example.test/login', 'https://www.bank.example/login').warnings).toContain('mismatch')
    expect(analyzeLink('https://evil.example.test/login', 'paypal.example').warnings).toContain('mismatch')
    expect(analyzeLink('https://www.bank.example/x', 'bank.example').warnings).not.toContain('mismatch')
    expect(analyzeLink('https://evil.example.test/', 'Click here').warnings).not.toContain('mismatch')
  })
  it('IDN, IP address, user info and plain http are named', () => {
    expect(analyzeLink('https://xn--pypal-4ve.example/', 'x').warnings).toContain('idn')
    expect(analyzeLink('https://xn--pypal-4ve.example/', 'x').unicodeHost).toBe('pаypal.example')
    expect(analyzeLink('https://192.0.2.7/login', 'x').warnings).toContain('ip')
    expect(analyzeLink('https://bank.example@evil.example.test/', 'x').warnings).toContain('userinfo')
    expect(analyzeLink('http://shop.example.test/', 'x').warnings).toContain('http')
  })
  it('a known redirector shows where it really leads', () => {
    const g = analyzeLink('https://www.google.com/url?q=https%3A%2F%2Fshop.example.test%2Fp%3Futm_source%3Dx&sa=D', 'x')
    expect(g.finalUrl).toBe('https://shop.example.test/p')
    const s = analyzeLink('https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fevil.example.test%2F&data=1', 'x')
    expect(s.finalUrl).toBe('https://evil.example.test/')
  })
})
