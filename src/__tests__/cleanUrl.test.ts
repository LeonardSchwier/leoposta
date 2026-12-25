import { describe, it, expect } from 'vitest'
import { cleanUrl, analyzeLink, registrableDomain, isWebUrl } from '../lib/cleanUrl'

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

describe('redirectors are followed only when they are real and lead to the web', () => {
  const wrap = (host: string, target: string) => `https://${host}/url?q=${encodeURIComponent(target)}`
  it('a target that is not http or https is not followed', () => {
    for (const target of ['javascript:alert(1)', 'file:///etc/passwd', 'ms-msdt:/id', 'data:text/html,x', 'mailto:a@example.test']) {
      expect(analyzeLink(wrap('www.google.com', target), 'x').finalUrl, target).toBeNull()
      expect(analyzeLink(`https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(target)}`, 'x').finalUrl, target).toBeNull()
    }
  })
  it('a host that only looks like Google is not a redirector', () => {
    for (const host of ['google.evil.test', 'www.google.evil.test', 'google.com.evil.test', 'evilgoogle.com', 'google.io', 'sites.google.evil.example']) {
      expect(analyzeLink(wrap(host, 'https://shop.example.test/'), 'x').finalUrl, host).toBeNull()
    }
    for (const host of ['google.com', 'www.google.de', 'www.google.co.uk', 'google.com.au']) {
      expect(analyzeLink(wrap(host, 'https://shop.example.test/'), 'x').finalUrl, host).toBe('https://shop.example.test/')
    }
  })
  it('host line and warnings describe the target of a redirect', () => {
    const a = analyzeLink(wrap('www.google.com', 'http://bank.example@192.0.2.7/login'), 'www.google.com')
    expect(a.host).toBe('192.0.2.7')
    expect(a.domain).toBe('192.0.2.7')
    expect(a.warnings).toEqual(['mismatch', 'ip', 'userinfo', 'http'])
    expect(a.url).toContain('www.google.com/url')
    expect(analyzeLink(wrap('www.google.com', 'https://xn--pypal-4ve.example/'), 'x').warnings).toEqual(['idn'])
  })
})

describe('link text with several words', () => {
  const warns = (text: string) => analyzeLink('https://evil.example.test/', text).warnings.includes('mismatch')
  it('the first address in the text is compared with the link', () => {
    expect(warns('https://paypal.com/login now')).toBe(true)
    expect(warns('Go to www.bank.example today')).toBe(true)
    expect(warns('Sign in (paypal.com) to continue')).toBe(true)
    expect(warns('paypal.com/login\n now')).toBe(true)
    expect(warns(`${'Please read this. '.repeat(30)} https://bank.example`)).toBe(true)
  })
  it('ordinary text, file names and mail addresses do not warn', () => {
    expect(warns('Click here now')).toBe(false)
    expect(warns('Download report.pdf here')).toBe(false)
    expect(warns('Learn Node.js, e.g. today')).toBe(false)
    expect(warns('Write to max@bank.example today')).toBe(false)
    expect(warns('See evil.example.test/help now')).toBe(false)
  })
})

describe('isWebUrl', () => {
  it('only http and https', () => {
    expect(isWebUrl('https://a.example.test/')).toBe(true)
    expect(isWebUrl('HTTP://a.example.test/')).toBe(true)
    for (const u of ['javascript:alert(1)', 'file:///x', 'ms-msdt:/id', 'data:text/html,x', '', 'not a url']) expect(isWebUrl(u), u).toBe(false)
  })
})
