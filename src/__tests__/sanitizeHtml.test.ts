import { describe, it, expect } from 'vitest'
import { sanitizeHtml, hasRemoteImages } from '../lib/sanitizeHtml'

function el(html: string, opts?: { allowRemoteImages?: boolean }) {
  const d = document.createElement('div')
  d.innerHTML = sanitizeHtml(html, opts)
  return d
}

describe('sanitizeHtml', () => {
  it('keeps bounded ordered-list starts only on numbered lists', () => {
    const result = el('<ol start="3"><li start="8">Third</li></ol><ol start="none"></ol><ol start="1234567"></ol>')
    expect(result.querySelector('ol')?.getAttribute('start')).toBe('3')
    expect(result.querySelectorAll('[start]')).toHaveLength(1)
  })

  it('adds rel noopener noreferrer on target links', () => {
    const a = el('<a href="https://x" target="_blank">x</a>').querySelector('a')!
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
  })
  it('drops the text of script, style and title elements, not only their tags', () => {
    const d = el('<title>Order page</title><style>p{color:red}</style><p>Hello</p><script type="application/ld+json">{"@type":"Order"}</script><script>track()</script>')
    expect(d.textContent).toBe('Hello')
  })
  it('drops javascript: href', () => {
    expect(el('<a href="javascript:alert(1)">x</a>').querySelector('a')!.hasAttribute('href')).toBe(false)
  })
  it('drops onerror', () => {
    expect(el('<img src="x" onerror="alert(1)">').querySelector('img')!.hasAttribute('onerror')).toBe(false)
  })
  it('drops id and name', () => {
    const d = el('<div id="a" name="b">t</div>').querySelector('div')!
    expect(d.hasAttribute('id')).toBe(false)
    expect(d.hasAttribute('name')).toBe(false)
  })
  it('drops style with url()', () => {
    expect(el('<p style="background:url(http://t/p.gif)">x</p>').querySelector('p')!.hasAttribute('style')).toBe(false)
  })
  it('drops style that hides url() via CSS escapes or image-set', () => {
    expect(el('<p style="background:\\75rl(http://t/p.gif)">x</p>').querySelector('p')!.hasAttribute('style')).toBe(false)
    expect(el('<p style="background:image-set(\'http://t/p.gif\' 1x)">x</p>').querySelector('p')!.hasAttribute('style')).toBe(false)
  })
  it('drops declarations that use a variable of the app theme and keeps the others', () => {
    const style = (css: string) => el(`<p style="${css}">x</p>`).querySelector('p')!.getAttribute('style')
    expect(style('color:var(--color-success);font-weight:bold')).toBe('font-weight:bold')
    expect(style('border-left:4px solid VAR( --color-success )')).toBeNull()
    expect(style('color:red;background:color-mix(in srgb, var(--color-success) 7%, transparent)')).toBe('color:red')
  })
  it('keeps harmless style', () => {
    expect(el('<p style="color:red">x</p>').querySelector('p')!.getAttribute('style')).toContain('color')
  })
  it('blocks remote images by default', () => {
    const i = el('<img src="https://t/p.gif">').querySelector('img')!
    expect(i.hasAttribute('src')).toBe(false)
    expect(i.getAttribute('data-remote-src')).toBe('https://t/p.gif')
  })
  it('keeps remote images when allowed', () => {
    const i = el('<img src="https://t/p.gif">', { allowRemoteImages: true }).querySelector('img')!
    expect(i.getAttribute('src')).toBe('https://t/p.gif')
  })
  it('keeps cid images', () => {
    expect(el('<img src="cid:abc">').querySelector('img')!.getAttribute('src')).toBe('cid:abc')
  })
  it('detects remote images', () => {
    expect(hasRemoteImages('<img src="https://t/p.gif">')).toBe(true)
    expect(hasRemoteImages('<img src="cid:a">')).toBe(false)
    expect(hasRemoteImages('')).toBe(false)
  })
})

describe('remote image blocking cannot be bypassed by URL spelling', () => {
  const tricks = [
    '<img src="ht&#x09;tps://tracker.example/t.gif">',
    '<img src="https&#x0A;://tracker.example/n.gif">',
    '<img src="&#x01;https://tracker.example/c.gif">',
    '<img src="&#x0D;https://tracker.example/r.gif">',
    '<img src="HTTPS://tracker.example/u.gif">'
  ]
  for (const html of tricks) {
    it(`holds back ${JSON.stringify(html)}`, () => {
      const img = el(html).querySelector('img')!
      expect(img.hasAttribute('src')).toBe(false)
      expect(img.getAttribute('data-remote-src')).toMatch(/^https:\/\/tracker\.example\//i)
      expect(hasRemoteImages(html)).toBe(true)
    })
  }
  it('keeps embedded cid: and data: images', () => {
    expect(el('<img src="cid:logo@x">').querySelector('img')!.getAttribute('src')).toBe('cid:logo@x')
    expect(el('<img src="data:image/png;base64,AAAA">').querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(hasRemoteImages('<img src="cid:logo@x">')).toBe(false)
  })
  it('loads the image once the user allowed remote images', () => {
    expect(el('<img src="https://img.example/a.png">', { allowRemoteImages: true }).querySelector('img')!.getAttribute('src')).toBe('https://img.example/a.png')
  })
})

describe('sanitizeHtml links', () => {
  it('forces target=_blank on every link, overriding _self and _top', () => {
    const d = el('<a href="https://a.test/" target="_self">a</a><a href="https://b.test/" target="_top">b</a><a href="https://c.test/">c</a>')
    for (const a of Array.from(d.querySelectorAll('a'))) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })
  it('drops a target on an anchor without href', () => {
    expect(el('<a target="_top">x</a>').querySelector('a')!.hasAttribute('target')).toBe(false)
  })
})

describe('sanitizeMail: tracking protection', () => {
  const mail = '<p>Hi</p><img src="https://news.example.test/logo.png" width="120" height="40" alt="Logo">' +
    '<img src="https://news.example.test/p.gif" width="1" height="1" alt="">' +
    '<img src="https://list.example.test/track/open.php?u=1" alt="">' +
    '<img src="https://news.example.test/x.png" style="display:none">'

  it('removes pixels and known open-trackers even when remote images are allowed, and counts them', async () => {
    const { sanitizeMail } = await import('../lib/sanitizeHtml')
    const r = sanitizeMail(mail, { allowRemoteImages: true, trackingProtection: true })
    expect(r.trackers).toBe(3)
    const doc = new DOMParser().parseFromString(r.html, 'text/html')
    expect([...doc.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['https://news.example.test/logo.png'])
  })

  it('before "Load images" the trackers are counted too, and none of them waits to be loaded later', async () => {
    const { sanitizeMail } = await import('../lib/sanitizeHtml')
    const r = sanitizeMail(mail, { allowRemoteImages: false, trackingProtection: true })
    expect(r.trackers).toBe(3)
    const doc = new DOMParser().parseFromString(r.html, 'text/html')
    expect([...doc.querySelectorAll('img[data-remote-src]')].map((i) => i.getAttribute('data-remote-src'))).toEqual(['https://news.example.test/logo.png'])
  })

  it('with the protection off, today\'s behaviour: all images load after "Load images"', async () => {
    const { sanitizeMail } = await import('../lib/sanitizeHtml')
    const r = sanitizeMail(mail, { allowRemoteImages: true, trackingProtection: false })
    expect(r.trackers).toBe(0)
    expect(new DOMParser().parseFromString(r.html, 'text/html').querySelectorAll('img')).toHaveLength(4)
  })
})

describe('hidden content', () => {
  it('keeps the hidden attribute, so text the mail hides stays hidden', () => {
    const d = document.createElement('div')
    d.innerHTML = sanitizeHtml('<p>shown</p><span hidden>secret</span>')
    expect(d.querySelector('span')?.hasAttribute('hidden')).toBe(true)
  })
})
