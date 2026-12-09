import { describe, it, expect } from 'vitest'
import { safeView } from '../lib/safeView'
import { sanitizeMail } from '../lib/sanitizeHtml'
import { linearTime } from './linearTime'

const view = (html: string) => safeView(sanitizeMail(html).html)
const dom = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d }

describe('safeView', () => {
  it('keeps text, headings, paragraphs, lists, quotes, emphasis, links and line breaks', () => {
    const out = dom(view('<h1>Title</h1><p>One <b>bold</b> <em>em</em><br>two</p><ul><li>a</li><li>b</li></ul><blockquote>quoted</blockquote><p><a href="https://shop.example.test/x">link</a></p>'))
    expect(out.querySelector('h1')?.textContent).toBe('Title')
    expect(out.querySelector('p b')?.textContent).toBe('bold')
    expect(out.querySelector('p em')?.textContent).toBe('em')
    expect(out.querySelector('p br')).not.toBeNull()
    expect(Array.from(out.querySelectorAll('ul li')).map((l) => l.textContent)).toEqual(['a', 'b'])
    expect(out.querySelector('blockquote')?.textContent).toBe('quoted')
    const a = out.querySelector('a')!
    expect(a.getAttribute('href')).toBe('https://shop.example.test/x')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('drops the mail\'s fonts, colours, backgrounds, sizes and alignment', () => {
    const out = dom(view('<div style="background:#000;color:#fff;font-family:Comic Sans;width:600px"><font face="Arial" color="red" size="7">Big</font><span style="font-size:40px">huge</span></div><table bgcolor="#123" width="600"><tr><td align="center" style="padding:40px">cell</td></tr></table>'))
    for (const el of Array.from(out.querySelectorAll('*'))) {
      expect(Array.from(el.attributes).map((x) => x.name).filter((n) => !['href', 'target', 'rel', 'src', 'alt', 'data-remote-src', 'title'].includes(n))).toEqual([])
    }
    expect(out.querySelector('font')).toBeNull()
    expect(out.textContent).toContain('Big')
    expect(out.textContent).toContain('huge')
    expect(out.textContent).toContain('cell')
  })

  it('removes text the mail hides, instead of showing it once the styles are gone', () => {
    const hidden = [
      'display:none', 'display: NONE !important', 'visibility:hidden', 'opacity:0', 'opacity: 0.0', 'font-size:0', 'font-size:0px',
      'max-height:0;overflow:hidden', 'height:0px; overflow: hidden', 'mso-hide:all;display:none'
    ]
    for (const style of hidden) {
      const out = dom(view(`<p>shown</p><div style="${style}">secret preheader</div>`))
      expect(out.textContent, style).not.toContain('secret')
      expect(out.textContent, style).toContain('shown')
    }
    expect(dom(view('<p>shown</p><span hidden>secret</span>')).textContent).not.toContain('secret')
    expect(dom(view('<div style="opacity:0.5;font-size:10px;max-height:0">kept</div>')).textContent).toContain('kept')
  })

  it('turns layout tables into blocks in reading order and keeps data tables with header cells as plain tables', () => {
    const layout = dom(view('<table><tr><td>left</td><td>right</td></tr><tr><td><table><tr><td>inner</td></tr></table></td></tr></table>'))
    expect(layout.querySelector('table, tr, td')).toBeNull()
    expect(layout.textContent?.replace(/\s+/g, ' ').trim()).toBe('left right inner')
    const data = dom(view('<table width="500"><tr><th style="color:red">Item</th><th>Price</th></tr><tr><td>Tea</td><td bgcolor="#eee">3.50</td></tr></table>'))
    expect(Array.from(data.querySelectorAll('th')).map((t) => t.textContent)).toEqual(['Item', 'Price'])
    expect(Array.from(data.querySelectorAll('td')).map((t) => t.textContent)).toEqual(['Tea', '3.50'])
    expect(data.querySelector('[style],[bgcolor],[width]')).toBeNull()
  })

  it('keeps images with their remote-blocking marker and alt text, without sizes', () => {
    const out = dom(view('<img src="https://img.example.test/a.png" width="600" height="200" alt="Banner" style="border:0">'))
    const img = out.querySelector('img')!
    expect(img.getAttribute('data-remote-src')).toBe('https://img.example.test/a.png')
    expect(img.getAttribute('src')).toBeNull()
    expect(img.getAttribute('alt')).toBe('Banner')
    expect(img.hasAttribute('width')).toBe(false)
    const local = dom(safeView('<img src="cid:logo" alt="Logo">')).querySelector('img')!
    expect(local.getAttribute('src')).toBe('cid:logo')
  })

  it('never lets an unsafe link or image source through, even when given unsanitised input', () => {
    const out = dom(safeView('<a href="javascript:alert(1)">x</a><img src="javascript:alert(1)"><a href="data:text/html,x">d</a><script>alert(1)</script><a href="https://ok.example.test/" onclick="alert(1)">ok</a>'))
    expect(out.querySelector('script')).toBeNull()
    expect(out.querySelector('[onclick]')).toBeNull()
    expect(Array.from(out.querySelectorAll('a[href]')).map((a) => a.getAttribute('href'))).toEqual(['https://ok.example.test/'])
    expect(out.querySelector('img[src]')).toBeNull()
  })

  it('empty input gives empty output and nesting as deep as a browser builds keeps its text', () => {
    expect(safeView('')).toBe('')
    const deep = '<div><span>'.repeat(200) + 'deep' + '</span></div>'.repeat(200)
    expect(dom(safeView(deep)).textContent).toBe('deep')
  })

  it('takes linear time in the size of the mail', () => {
    const t = linearTime((n) => { const html = '<table><tr><td style="color:red"><span>x</span></td></tr></table>'.repeat(n / 10); return () => safeView(html) }, { n: 2000 })
    expect(t.ok, t.detail).toBe(true)
  })
})

describe('safeView order', () => {
  it('keeps the text order around unwrapped inline elements', () => {
    expect(dom(view('<p>One <span>two</span> <font>three</font> four</p>')).textContent).toBe('One two three four')
    expect(dom(view('<p>a<a href="https://x.example.test/">b<span>c</span></a>d</p>')).querySelector('p')!.innerHTML).toBe('a<a href="https://x.example.test/" target="_blank" rel="noopener noreferrer">bc</a>d')
  })
})

describe('safeView URLs', () => {
  it('reads a URL the way the browser does: tabs, line breaks and control characters inside do not count', () => {
    const out = dom(safeView('<img alt="a" src="ht\ttps://img.example.test/a.png"><img alt="b" src="\u0001https://img.example.test/b.png"><a href="https\n://x.example.test/">x</a><a href="jav\tascript:alert(1)">bad</a><a href=" https://x.example.test/a b ">space</a>'))
    expect(Array.from(out.querySelectorAll('img')).map((i) => i.getAttribute('src'))).toEqual(['https://img.example.test/a.png', 'https://img.example.test/b.png'])
    expect(Array.from(out.querySelectorAll('a[href]')).map((a) => a.getAttribute('href'))).toEqual(['https://x.example.test/', 'https://x.example.test/a b'])
  })
})
