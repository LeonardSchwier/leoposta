// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import { attributesFor, sanitizeShell, startPlatform, shellState, windowControlsReady, fontFamilyCss, type ShellAppearance } from '../lib/shell'

const payload = (over: Partial<ShellAppearance> = {}): ShellAppearance => ({
  platform: 'linux',
  desktop: 'gnome',
  colorScheme: 'light',
  accentRgb: null,
  accentName: 'blue',
  contrast: 'normal',
  reducedMotion: false,
  font: { family: 'Adwaita Sans', sizePt: 11, textScale: 1 },
  monospaceFont: { family: 'Adwaita Mono', sizePt: 11, textScale: 1 },
  buttonLayout: { start: [], end: ['close'] },
  titlebarActions: { double: 'toggle-maximize', middle: 'none', right: 'menu' },
  overlayScrolling: true,
  windowState: 'normal',
  windowControls: true,
  focused: true,
  ...over,
})

describe('sanitizeShell', () => {
  it('accepts the payload of the Rust shell', () => {
    expect(sanitizeShell(payload())).toEqual(payload())
  })

  it('rejects what is not a payload', () => {
    for (const bad of [null, undefined, 1, 'x', [], { platform: 'win' }]) expect(sanitizeShell(bad)).toBeNull()
  })

  it('drops unknown values instead of passing them into the page', () => {
    const s = sanitizeShell({
      ...payload(),
      colorScheme: 'purple',
      accentName: 'url(x)',
      contrast: 'max',
      windowState: '"><img>',
      buttonLayout: { start: ['close', 'spacer', 'close'], end: ['maximize', 7, 'minimize'] },
      titlebarActions: { double: 'rm -rf', middle: 'lower', right: 'menu' },
      font: { family: 'Evil"; } body { display:none', sizePt: 900, textScale: 'x' },
    })!
    expect(s.colorScheme).toBe('light')
    expect(s.accentName).toBe('blue')
    expect(s.contrast).toBe('normal')
    expect(s.windowState).toBe('normal')
    expect(s.buttonLayout).toEqual({ start: ['close'], end: ['maximize', 'minimize'] })
    expect(s.titlebarActions).toEqual({ double: 'none', middle: 'lower', right: 'menu' })
    expect(s.font.family).toBe('Adwaita Sans')
    expect(s.font.sizePt).toBe(11)
    expect(s.font.textScale).toBe(1)
  })
})

describe('fontFamilyCss', () => {
  it('puts the system font first and quotes it', () => {
    expect(fontFamilyCss('Cantarell', 'sans')).toBe('"Cantarell", system-ui, sans-serif')
    expect(fontFamilyCss('Adwaita Mono', 'mono')).toBe('"Adwaita Mono", monospace')
  })
})

describe('attributesFor', () => {
  const base = { platform: 'gnome' as const, prefersDark: false, highContrast: false, reducedMotion: false, focused: true }

  it('uses the media queries in the browser', () => {
    expect(attributesFor({ ...base, shell: null, prefersDark: true, highContrast: true })).toEqual({
      'data-platform': 'gnome',
      'data-shell': 'browser',
      'data-color-scheme': 'dark',
      'data-accent': 'blue',
      'data-contrast': 'high',
      'data-reduced-motion': null,
      'data-window-state': null,
      'data-backdrop': null,
    })
  })

  it('takes the shell payload as the truth on the desktop', () => {
    const attrs = attributesFor({
      ...base,
      prefersDark: false,
      reducedMotion: false,
      focused: false,
      shell: payload({ colorScheme: 'dark', accentName: 'pink', contrast: 'high', reducedMotion: true, windowState: 'maximized', focused: false }),
    })
    expect(attrs).toMatchObject({
      'data-shell': 'desktop',
      'data-color-scheme': 'dark',
      'data-accent': 'pink',
      'data-contrast': 'high',
      'data-reduced-motion': '',
      'data-window-state': 'maximized',
      'data-backdrop': '',
    })
  })
})

describe('startPlatform', () => {
  let stop: (() => void) | undefined
  afterEach(() => {
    stop?.()
    stop = undefined
    delete (window as any).__LEOPOSTA_SHELL__
    delete (window as any).__TAURI_INTERNALS__
    document.documentElement.removeAttribute('style')
  })

  function media(matches: Record<string, boolean>) {
    const listeners: Record<string, Array<() => void>> = {}
    const mm = (q: string) => ({
      get matches() { return !!matches[q] },
      addEventListener: (_: string, f: () => void) => { (listeners[q] ||= []).push(f) },
      removeEventListener: (_: string, f: () => void) => { listeners[q] = (listeners[q] || []).filter((x) => x !== f) },
    })
    return { mm, fire: (q: string, v: boolean) => { matches[q] = v; for (const f of listeners[q] || []) f() }, listeners }
  }

  it('sets the attributes before the app mounts and follows the system in the browser', () => {
    const m = media({ '(prefers-color-scheme: dark)': false })
    stop = startPlatform(window, { matchMedia: m.mm as any })
    const html = document.documentElement
    expect(html.dataset.platform).toBe('gnome')
    expect(html.dataset.shell).toBe('browser')
    expect(html.dataset.colorScheme).toBe('light')
    m.fire('(prefers-color-scheme: dark)', true)
    expect(html.dataset.colorScheme).toBe('dark')
    stop()
    stop = undefined
    // Listeners are gone after stop().
    expect(m.listeners['(prefers-color-scheme: dark)']).toEqual([])
  })

  it('applies the desktop payload, its fonts and live updates from the shell', () => {
    ;(window as any).__LEOPOSTA_SHELL__ = payload({ font: { family: 'Cantarell', sizePt: 12, textScale: 1.25 } })
    stop = startPlatform(window, { matchMedia: media({}).mm as any })
    const html = document.documentElement
    expect(html.dataset.shell).toBe('desktop')
    expect(html.style.getPropertyValue('--shell-font-family')).toBe('"Cantarell", system-ui, sans-serif')
    // WebKitGTK already zooms the page by the text-scaling-factor
    // (devicePixelRatio 1.25): the base size must not be scaled again.
    expect(html.style.getPropertyValue('--shell-font-size')).toBe('12pt')
    expect(get(shellState)?.font.family).toBe('Cantarell')
    ;(window as any).__leopostaShellUpdate(payload({ colorScheme: 'dark', accentName: 'green' }))
    expect(html.dataset.colorScheme).toBe('dark')
    expect(html.dataset.accent).toBe('green')
    // A broken update is ignored, the last good state stays.
    ;(window as any).__leopostaShellUpdate('garbage')
    expect(html.dataset.colorScheme).toBe('dark')
  })

  it('takes the backdrop state from the shell on the desktop', () => {
    ;(window as any).__LEOPOSTA_SHELL__ = payload({ focused: true })
    stop = startPlatform(window, { matchMedia: media({}).mm as any, hasFocus: () => false })
    const html = document.documentElement
    // WebKitGTK reports no document focus on Wayland: the shell is the truth.
    expect(html.hasAttribute('data-backdrop')).toBe(false)
    ;(window as any).__leopostaShellUpdate(payload({ focused: false }))
    expect(html.hasAttribute('data-backdrop')).toBe(true)
    ;(window as any).__leopostaShellUpdate(payload({ focused: true }))
    expect(html.hasAttribute('data-backdrop')).toBe(false)
  })

  it('tracks window focus as the backdrop state in the browser', () => {
    stop = startPlatform(window, { matchMedia: media({}).mm as any, hasFocus: () => true })
    const html = document.documentElement
    expect(html.hasAttribute('data-backdrop')).toBe(false)
    window.dispatchEvent(new Event('blur'))
    expect(html.hasAttribute('data-backdrop')).toBe(true)
    window.dispatchEvent(new Event('focus'))
    expect(html.hasAttribute('data-backdrop')).toBe(false)
  })

  it('shows window controls only after the IPC probe succeeded', async () => {
    const invoke = vi.fn().mockResolvedValue(true)
    ;(window as any).__LEOPOSTA_SHELL__ = payload()
    ;(window as any).__TAURI_INTERNALS__ = { invoke }
    stop = startPlatform(window, { matchMedia: media({}).mm as any })
    await vi.waitFor(() => expect(get(windowControlsReady)).toBe(true))
    expect(invoke).toHaveBeenCalledWith('window_action', { action: 'probe' })
  })

  it('keeps window controls hidden when the IPC is refused', async () => {
    const invoke = vi.fn().mockRejectedValue('window_action not allowed')
    ;(window as any).__LEOPOSTA_SHELL__ = payload()
    ;(window as any).__TAURI_INTERNALS__ = { invoke }
    const err = vi.spyOn(console, 'warn').mockImplementation(() => {})
    stop = startPlatform(window, { matchMedia: media({}).mm as any })
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
    await Promise.resolve()
    expect(get(windowControlsReady)).toBe(false)
    err.mockRestore()
  })

  it('never probes in the browser or when the shell did not grant controls', () => {
    const invoke = vi.fn().mockResolvedValue(true)
    ;(window as any).__TAURI_INTERNALS__ = { invoke }
    stop = startPlatform(window, { matchMedia: media({}).mm as any })
    stop()
    ;(window as any).__LEOPOSTA_SHELL__ = payload({ windowControls: false })
    stop = startPlatform(window, { matchMedia: media({}).mm as any })
    expect(invoke).not.toHaveBeenCalled()
    expect(get(windowControlsReady)).toBe(false)
  })
})
