import { describe, it, expect } from 'vitest'
import { isTrackingImage } from '../lib/trackers'

describe('isTrackingImage', () => {
  it('flags pixel-sized images by attributes or inline style', () => {
    expect(isTrackingImage({ src: 'https://news.example.test/a.gif', width: '1', height: '1' })).toBe(true)
    expect(isTrackingImage({ src: 'https://news.example.test/a.gif', width: '0', height: '0' })).toBe(true)
    expect(isTrackingImage({ src: 'https://news.example.test/a.gif', style: 'width:1px;height:1px' })).toBe(true)
    expect(isTrackingImage({ src: 'https://news.example.test/a.gif', style: 'width: 2px; height: 2px;' })).toBe(true)
  })
  it('flags hidden images', () => {
    expect(isTrackingImage({ src: 'https://x.example.test/i.png', style: 'display:none' })).toBe(true)
    expect(isTrackingImage({ src: 'https://x.example.test/i.png', style: 'visibility: hidden' })).toBe(true)
    expect(isTrackingImage({ src: 'https://x.example.test/i.png', style: 'opacity:0' })).toBe(true)
  })
  it('flags known open-tracking paths and hosts, whatever the size', () => {
    for (const src of [
      'https://list.example.test/track/open.php?u=1',
      'https://u123.ct.sendgrid.example/wf/open?upn=x',
      'https://news.example.test/open.php?id=9',
      'https://mailtrack.io/trace/mail/abc.png',
      'https://t.sidekickopen90.example/e1t/o/abc',
      'https://mandrillapp.com/track/open.php?u=1',
    ]) expect(isTrackingImage({ src, width: '600', height: '200' }), src).toBe(true)
  })
  it('keeps ordinary images, also small ones above 2 px and ones with an "open" word elsewhere', () => {
    expect(isTrackingImage({ src: 'https://news.example.test/logo.png', width: '120', height: '40' })).toBe(false)
    expect(isTrackingImage({ src: 'https://news.example.test/icon.png', width: '16', height: '16' })).toBe(false)
    expect(isTrackingImage({ src: 'https://news.example.test/open-source-day.png' })).toBe(false)
    expect(isTrackingImage({ src: 'cid:logo@example.test', width: '1', height: '1' })).toBe(false)
    expect(isTrackingImage({ src: 'https://x.example.test/i.png', style: 'opacity:0.5' })).toBe(false)
  })
})
