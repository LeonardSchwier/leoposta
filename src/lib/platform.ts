// Which native skin the app wears (docs/design/native-ui.md §1.1, D1):
// macOS and iPadOS get the macOS look, everything else the GNOME look.

export type Platform = 'gnome' | 'macos'

export interface NavigatorLike {
  userAgent?: string
  userAgentData?: { platform?: string }
}

const SKINS: readonly Platform[] = ['gnome', 'macos']

/**
 * `search` may carry `?platform=gnome|macos` (so e2e tests and screenshots can
 * render both skins; it only changes the look, never what the app may do).
 * `shellPlatform` is the desktop shell's own platform: there the URL has no say.
 */
export function detectPlatform(nav: NavigatorLike, search = '', shellPlatform?: 'linux' | 'macos'): Platform {
  if (shellPlatform) return shellPlatform === 'macos' ? 'macos' : 'gnome'
  const forced = new URLSearchParams(search).get('platform')
  if (forced && (SKINS as readonly string[]).includes(forced)) return forced as Platform
  const uaPlatform = nav.userAgentData?.platform
  if (uaPlatform) return uaPlatform === 'macOS' ? 'macos' : 'gnome'
  const ua = nav.userAgent || ''
  // iPadOS Safari reports itself as a Mac; an iPhone says "like Mac OS X".
  if (/\b(iPhone|iPod)\b/.test(ua)) return 'gnome'
  return /Macintosh|Mac OS X/.test(ua) ? 'macos' : 'gnome'
}
