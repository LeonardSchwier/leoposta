export type Platform = 'gnome' | 'macos'

export interface NavigatorLike {
  userAgent?: string
  userAgentData?: { platform?: string }
}

const SKINS: readonly Platform[] = ['gnome', 'macos']

export function detectPlatform(nav: NavigatorLike, search = '', shellPlatform?: 'linux' | 'macos'): Platform {
  if (shellPlatform) return shellPlatform === 'macos' ? 'macos' : 'gnome'
  const forced = new URLSearchParams(search).get('platform')
  if (forced && (SKINS as readonly string[]).includes(forced)) return forced as Platform
  const uaPlatform = nav.userAgentData?.platform
  if (uaPlatform) return uaPlatform === 'macOS' ? 'macos' : 'gnome'
  const ua = nav.userAgent || ''
  if (/\b(iPhone|iPod)\b/.test(ua)) return 'gnome'
  return /Macintosh|Mac OS X/.test(ua) ? 'macos' : 'gnome'
}
