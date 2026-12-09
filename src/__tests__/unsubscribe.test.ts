import { describe, it, expect } from 'vitest'
import { unsubscribeFor, bodyUnsubscribeLink } from '../lib/unsubscribe'

const footer = (label: string, href: string) => `<p>Hallo</p><p><a href="https://news.example.test/article">Read more</a></p><p><a href="${href}">${label}</a></p>`

describe('bodyUnsubscribeLink: an opt-out link in the mail text', () => {
  it('finds it by its words in English, German and other languages', () => {
    for (const label of ['Unsubscribe', 'Click here to unsubscribe', 'Abmelden', 'Newsletter abbestellen', 'Vom Newsletter austragen', 'Se désabonner', 'Darse de baja', 'Disiscriviti', 'Uitschrijven', 'Opt out']) {
      expect(bodyUnsubscribeLink(footer(label, 'https://news.example.test/bye?u=1'), ''), label).toBe('https://news.example.test/bye?u=1')
    }
  })

  it('also by the title or aria-label of an image link', () => {
    expect(bodyUnsubscribeLink('<a href="https://news.example.test/x" title="Abmelden"><img alt=""></a>', '')).toBe('https://news.example.test/x')
    expect(bodyUnsubscribeLink('<a href="https://news.example.test/y" aria-label="unsubscribe"><img alt=""></a>', '')).toBe('https://news.example.test/y')
  })

  it('ignores links that are not https or carry credentials, and ordinary links', () => {
    expect(bodyUnsubscribeLink(footer('Unsubscribe', 'http://news.example.test/bye'), '')).toBeNull()
    expect(bodyUnsubscribeLink(footer('Unsubscribe', 'javascript:alert(1)'), '')).toBeNull()
    expect(bodyUnsubscribeLink(footer('Unsubscribe', 'https://a:b@news.example.test/bye'), '')).toBeNull()
    expect(bodyUnsubscribeLink('<a href="https://news.example.test/a">Read more</a>', '')).toBeNull()
  })

  it('in a plain-text mail, an https URL on the line with the words or the next one', () => {
    expect(bodyUnsubscribeLink('', 'Thanks!\n\nTo unsubscribe visit https://news.example.test/u/9 today.\n')).toBe('https://news.example.test/u/9')
    expect(bodyUnsubscribeLink('', 'Newsletter abbestellen:\nhttps://news.example.test/ab\n')).toBe('https://news.example.test/ab')
    expect(bodyUnsubscribeLink('', 'See https://news.example.test/a\nNothing else.')).toBeNull()
  })

  it('scripts in the mail never run while it is searched', () => {
    let ran = false
    ;(globalThis as Record<string, unknown>).__lpRan = () => { ran = true }
    bodyUnsubscribeLink('<img src="x" onerror="__lpRan()"><script>__lpRan()</script><a href="https://news.example.test/u">unsubscribe</a>', '')
    expect(ran).toBe(false)
  })
})

describe('unsubscribeFor: what the banner offers', () => {
  const base = { body: '', bodyHtml: '' }
  it('the List-Unsubscribe header wins over a link in the text', () => {
    const u = unsubscribeFor({ ...base, bodyHtml: footer('Unsubscribe', 'https://other.example.test/x'), unsubscribe: { url: 'https://news.example.test/h', mailto: null, oneClick: true } })
    expect(u).toEqual({ url: 'https://news.example.test/h', mailto: null, source: 'header' })
  })
  it('a header with only mailto keeps it', () => {
    const mailto = { to: 'leave@news.example.test', subject: 'stop', body: '' }
    expect(unsubscribeFor({ ...base, unsubscribe: { url: null, mailto, oneClick: false } })).toEqual({ url: null, mailto, source: 'header' })
  })
  it('without the header, the text link; without either, nothing', () => {
    expect(unsubscribeFor({ ...base, bodyHtml: footer('Abmelden', 'https://news.example.test/b') }))
      .toEqual({ url: 'https://news.example.test/b', mailto: null, source: 'body' })
    expect(unsubscribeFor({ ...base, bodyHtml: '<p>Hi</p>', unsubscribe: null })).toBeNull()
  })
})
