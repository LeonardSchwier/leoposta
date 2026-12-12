import { afterEach, describe, expect, it } from 'vitest'
import { sanitizeShellAppearance } from '@leonardschwier/leoforma'
import { sanitizeShell, startPlatform, type ShellWindow } from '../lib/shell'

const ACCENTS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'slate']
const BUTTONS = ['close', 'minimize', 'maximize']
const ACTIONS = ['toggle-maximize', 'minimize', 'lower', 'menu', 'none']
const STATES = ['normal', 'maximized', 'tiled', 'fullscreen', 'solid']

function oneOf(v: unknown, allowed: string[], fallback: string) {
  return typeof v === 'string' && allowed.includes(v) ? v : fallback
}

function rec(v: unknown): Record<string, unknown> {
  return (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
}

function num(v: unknown, min: number, max: number, fallback: number) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback
}

function legacyFamily(v: unknown, fallback: string) {
  return typeof v === 'string' && v.length <= 100 && /^[\p{L}\p{N} ._'-]+$/u.test(v) && v.trim() ? v.trim() : fallback
}

function legacyFont(v: unknown, fallback: string) {
  const f = rec(v)
  return { family: legacyFamily(f.family, fallback), sizePt: num(f.sizePt, 4, 72, 11), textScale: num(f.textScale, 0.5, 3, 1) }
}

function legacyButtons(v: unknown) {
  if (!Array.isArray(v)) return []
  const out: unknown[] = []
  for (const b of v) if (BUTTONS.includes(b) && !out.includes(b)) out.push(b)
  return out
}

function legacy(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.platform !== 'linux' && r.platform !== 'macos') return null
  const layout = rec(r.buttonLayout)
  const actions = rec(r.titlebarActions)
  const rgb = Array.isArray(r.accentRgb) && r.accentRgb.length === 3 && r.accentRgb.every((c) => typeof c === 'number' && c >= 0 && c <= 1) ? r.accentRgb : null
  return {
    platform: r.platform,
    desktop: oneOf(r.desktop, ['gnome', 'kde', 'other'], 'other'),
    colorScheme: r.colorScheme === 'dark' ? 'dark' : 'light',
    accentRgb: rgb,
    accentName: oneOf(r.accentName, ACCENTS, 'blue'),
    contrast: r.contrast === 'high' ? 'high' : 'normal',
    reducedMotion: r.reducedMotion === true,
    font: legacyFont(r.font, 'Adwaita Sans'),
    monospaceFont: legacyFont(r.monospaceFont, 'Adwaita Mono'),
    buttonLayout: { start: legacyButtons(layout.start), end: legacyButtons(layout.end) },
    titlebarActions: {
      double: oneOf(actions.double, ACTIONS, 'none'),
      middle: oneOf(actions.middle, ACTIONS, 'none'),
      right: oneOf(actions.right, ACTIONS, 'none'),
    },
    overlayScrolling: r.overlayScrolling !== false,
    windowState: oneOf(r.windowState, STATES, 'normal'),
    windowControls: r.windowControls === true,
    focused: r.focused !== false,
  }
}

const full = {
  platform: 'linux',
  desktop: 'gnome',
  colorScheme: 'dark',
  accentRgb: [0.2, 0.5, 0.9],
  accentName: 'teal',
  contrast: 'high',
  reducedMotion: true,
  font: { family: 'Cantarell', sizePt: 12, textScale: 1.25 },
  monospaceFont: { family: 'Source Code Pro', sizePt: 10, textScale: 1 },
  buttonLayout: { start: ['close'], end: ['minimize', 'maximize'] },
  titlebarActions: { double: 'toggle-maximize', middle: 'lower', right: 'menu' },
  overlayScrolling: false,
  windowState: 'tiled',
  windowControls: true,
  focused: false,
}

const agreeing: Array<[string, unknown]> = [
  ['a complete payload', full],
  ['only the platform', { platform: 'macos' }],
  ['unknown enum values', { platform: 'linux', colorScheme: 'purple', accentName: 'url(x)', contrast: 'max', windowState: '"><img>', desktop: 'bsd' }],
  ['duplicate and unknown buttons', { platform: 'linux', buttonLayout: { start: ['close', 'spacer', 'close'], end: ['maximize', 7, 'minimize'] } }],
  ['a hostile family', { platform: 'linux', font: { family: 'Evil"; } body { display:none', sizePt: 900, textScale: 'x' } }],
  ['out of range numbers', { platform: 'linux', font: { family: 'A', sizePt: 3, textScale: 3.1 }, monospaceFont: { family: 'B', sizePt: 72, textScale: 0.5 } }],
  ['a family padded within the limit', { platform: 'linux', font: { family: '  Cantarell  ' } }],
  ['a blank family', { platform: 'linux', font: { family: '   ' } }],
  ['a 101 character family', { platform: 'linux', font: { family: 'a'.repeat(101) } }],
  ['a 100 character family', { platform: 'linux', font: { family: 'a'.repeat(100) } }],
  ['wrong container types', { platform: 'linux', font: 'x', buttonLayout: [], titlebarActions: 5, accentRgb: [2, 0, 0] }],
  ['extra keys', { platform: 'linux', constructor: 1, extra: { a: 1 } }],
]

describe('sanitizeShell against the Leoforma contract (golden)', () => {
  for (const [name, payload] of agreeing) {
    it(`matches the previous sanitiser for ${name}`, () => {
      expect(sanitizeShell(payload)).toEqual(legacy(payload))
    })
  }

  it('returns null where the previous sanitiser did', () => {
    for (const bad of [null, undefined, 0, 1, 'x', true, [], [full], {}, { platform: 'win' }, { colorScheme: 'dark' }]) {
      expect(sanitizeShell(bad)).toEqual(legacy(bad))
      expect(sanitizeShell(bad)).toBeNull()
    }
  })

  it('differs: the contract accepts a payload without platform, the local parser does not', () => {
    const noPlatform = { colorScheme: 'dark' }
    expect(sanitizeShellAppearance(noPlatform)).not.toBeNull()
    expect(sanitizeShell(noPlatform)).toBeNull()
    expect(legacy(noPlatform)).toBeNull()
  })

  it('differs: the family limit is checked after trimming, not before', () => {
    const padded = { platform: 'linux', font: { family: `${' '.repeat(10)}${'a'.repeat(100)}` } }
    expect(legacy(padded)?.font.family).toBe('Adwaita Sans')
    expect(sanitizeShell(padded)?.font.family).toBe('a'.repeat(100))
    expect(sanitizeShellAppearance(padded)?.font.family).toBe('a'.repeat(100))
  })

  it('differs: the contract drops the Leoposta-only fields', () => {
    const shared = sanitizeShellAppearance(full) as unknown as Record<string, unknown>
    for (const key of ['platform', 'desktop', 'accentRgb', 'titlebarActions', 'overlayScrolling', 'windowControls']) {
      expect(shared).not.toHaveProperty(key)
      expect(sanitizeShell(full)).toHaveProperty(key)
    }
  })
})

describe('the live update hook', () => {
  const win = window as ShellWindow
  let stop: (() => void) | undefined
  afterEach(() => {
    stop?.()
    stop = undefined
    delete win.__LEOPOSTA_SHELL__
    document.documentElement.removeAttribute('style')
  })

  it('ignores invalid payloads and is removed on teardown', () => {
    win.__LEOPOSTA_SHELL__ = full
    stop = startPlatform(window, { matchMedia: () => ({ matches: false }) })
    const html = document.documentElement
    expect(html.dataset.theme).toBe('dark')
    expect(html.dataset.accent).toBe('teal')
    expect(html.getAttribute('data-window-buttons-end')).toBe('minimize maximize')
    for (const bad of [null, 'x', 3, [], { colorScheme: 'light' }, { platform: 'win' }]) {
      win.__leopostaShellUpdate?.(bad)
      expect(html.dataset.theme).toBe('dark')
      expect(html.dataset.accent).toBe('teal')
    }
    win.__leopostaShellUpdate?.({ ...full, colorScheme: 'light', accentName: 'red' })
    expect(html.dataset.theme).toBe('light')
    expect(html.dataset.accent).toBe('red')
    stop()
    stop = undefined
    expect(win.__leopostaShellUpdate).toBeUndefined()
  })
})
