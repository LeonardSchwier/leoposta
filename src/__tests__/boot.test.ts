import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { attributesFor, sanitizeShell, type ShellWindow } from '../lib/shell'
import { detectPlatform } from '../lib/platform'

const boot = readFileSync('public/boot.js', 'utf8')
const html = readFileSync('index.html', 'utf8')
const KEYS = ['data-platform', 'data-shell', 'data-color-scheme', 'data-accent', 'data-window-state'] as const

function runBoot(shell: unknown, dark: boolean, ua: string, search = '') {
  const root = document.documentElement
  for (const k of KEYS) root.removeAttribute(k)
  ;(window as ShellWindow).__LEOPOSTA_SHELL__ = shell
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (q: string) => ({ matches: dark && q === '(prefers-color-scheme: dark)' }) })
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua })
  window.history.replaceState(null, '', '/' + search)
  new Function(boot)()
  return Object.fromEntries(KEYS.map((k) => [k, root.getAttribute(k)]))
}

function expected(shell: unknown, dark: boolean, ua: string, search = '') {
  const s = sanitizeShell(shell)
  const a = attributesFor({ platform: detectPlatform({ userAgent: ua }, search, s?.platform), shell: s, prefersDark: dark, highContrast: false, reducedMotion: false, focused: true })
  return Object.fromEntries(KEYS.map((k) => [k, a[k] ?? null]))
}

const desktop = { platform: 'linux', colorScheme: 'dark', accentName: 'pink', windowState: 'maximized', windowControls: true }

describe('public/boot.js (first paint)', () => {
  afterEach(() => { delete (window as ShellWindow).__LEOPOSTA_SHELL__ })

  it('runs as a blocking script before the stylesheets and the app', () => {
    const at = html.indexOf('<script src="/boot.js"></script>')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(html.indexOf('type="module"'))
    expect(html.slice(0, at)).not.toMatch(/stylesheet/)
  })

  for (const [name, shell, dark, ua, search] of [
    ['desktop payload', desktop, false, 'X11; Linux', ''],
    ['desktop, odd values', { ...desktop, accentName: 'evil', windowState: 'x', colorScheme: 'light' }, true, 'Macintosh', '?platform=macos'],
    ['browser on Linux, dark', undefined, true, 'Mozilla/5.0 (X11; Linux x86_64)', ''],
    ['browser on a Mac', undefined, false, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4)', ''],
    ['browser, forced skin', undefined, false, 'Mozilla/5.0 (X11; Linux x86_64)', '?platform=macos'],
    ['iPhone', undefined, false, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)', ''],
  ] as const) {
    it(`sets the same attributes as src/lib/shell.ts: ${name}`, () => {
      expect(runBoot(shell, dark, ua, search)).toEqual(expected(shell, dark, ua, search))
    })
  }
})
