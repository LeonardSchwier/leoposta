// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { detectPlatform } from '../lib/platform'

const UA = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
}

describe('detectPlatform (docs/design/native-ui.md §1.1)', () => {
  it('gives macOS and iPadOS the macOS skin', () => {
    expect(detectPlatform({ userAgent: UA.mac })).toBe('macos')
    expect(detectPlatform({ userAgent: UA.ipad })).toBe('macos')
  })

  it('gives everything else the GNOME skin', () => {
    for (const ua of [UA.linux, UA.windows, UA.android, UA.iphone, '']) {
      expect(detectPlatform({ userAgent: ua }), ua).toBe('gnome')
    }
    expect(detectPlatform({})).toBe('gnome')
  })

  it('prefers userAgentData when the browser has it', () => {
    expect(detectPlatform({ userAgent: UA.linux, userAgentData: { platform: 'macOS' } })).toBe('macos')
    expect(detectPlatform({ userAgent: UA.mac, userAgentData: { platform: 'Linux' } })).toBe('gnome')
    // An empty platform string says nothing: fall back to the UA.
    expect(detectPlatform({ userAgent: UA.mac, userAgentData: { platform: '' } })).toBe('macos')
  })

  it('lets ?platform= pick a skin, and nothing else', () => {
    expect(detectPlatform({ userAgent: UA.linux }, '?platform=macos')).toBe('macos')
    expect(detectPlatform({ userAgent: UA.mac }, '?x=1&platform=gnome')).toBe('gnome')
    expect(detectPlatform({ userAgent: UA.mac }, '?platform=windows')).toBe('macos')
    expect(detectPlatform({ userAgent: UA.linux }, '?platform=<b>')).toBe('gnome')
  })

  it('never lets the desktop shell be overridden by the URL', () => {
    expect(detectPlatform({ userAgent: UA.mac }, '?platform=macos', 'linux')).toBe('gnome')
    expect(detectPlatform({ userAgent: UA.linux }, '', 'macos')).toBe('macos')
  })
})
