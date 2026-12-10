import { encodeBase64 } from './attachments'
import { writable } from 'svelte/store'
import { detectPlatform, type Platform } from './platform'

export type WindowButton = 'close' | 'minimize' | 'maximize'
export type TitlebarAction = 'toggle-maximize' | 'minimize' | 'lower' | 'menu' | 'none'
export type WindowState = 'normal' | 'maximized' | 'tiled' | 'fullscreen' | 'solid'

export interface ShellFont { family: string; sizePt: number; textScale: number }

export interface ShellAppearance {
  platform: 'linux' | 'macos'
  desktop: 'gnome' | 'kde' | 'other'
  colorScheme: 'light' | 'dark'
  accentRgb: [number, number, number] | null
  accentName: string
  contrast: 'normal' | 'high'
  reducedMotion: boolean
  font: ShellFont
  monospaceFont: ShellFont
  buttonLayout: { start: WindowButton[]; end: WindowButton[] }
  titlebarActions: { double: TitlebarAction; middle: TitlebarAction; right: TitlebarAction }
  overlayScrolling: boolean
  windowState: WindowState
  windowControls: boolean
  focused: boolean
}

export const GNOME_ACCENTS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'slate'] as const
const BUTTONS: readonly WindowButton[] = ['close', 'minimize', 'maximize']
const ACTIONS: readonly TitlebarAction[] = ['toggle-maximize', 'minimize', 'lower', 'menu', 'none']
const STATES: readonly WindowState[] = ['normal', 'maximized', 'tiled', 'fullscreen', 'solid']

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

function buttons(v: unknown): WindowButton[] {
  if (!Array.isArray(v)) return []
  const out: WindowButton[] = []
  for (const b of v) if ((BUTTONS as readonly unknown[]).includes(b) && !out.includes(b)) out.push(b)
  return out
}

function num(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback
}

function family(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.length <= 100 && /^[\p{L}\p{N} ._'-]+$/u.test(v) && v.trim() ? v.trim() : fallback
}

function font(v: unknown, fallbackFamily: string): ShellFont {
  const f = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  return {
    family: family(f.family, fallbackFamily),
    sizePt: num(f.sizePt, 4, 72, 11),
    textScale: num(f.textScale, 0.5, 3, 1),
  }
}

export function sanitizeShell(raw: unknown): ShellAppearance | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.platform !== 'linux' && r.platform !== 'macos') return null
  const layout = (r.buttonLayout && typeof r.buttonLayout === 'object' ? r.buttonLayout : {}) as Record<string, unknown>
  const actions = (r.titlebarActions && typeof r.titlebarActions === 'object' ? r.titlebarActions : {}) as Record<string, unknown>
  const rgb = Array.isArray(r.accentRgb) && r.accentRgb.length === 3 && r.accentRgb.every((c) => typeof c === 'number' && c >= 0 && c <= 1)
    ? (r.accentRgb as [number, number, number]) : null
  return {
    platform: r.platform,
    desktop: oneOf(r.desktop, ['gnome', 'kde', 'other'] as const, 'other'),
    colorScheme: r.colorScheme === 'dark' ? 'dark' : 'light',
    accentRgb: rgb,
    accentName: oneOf(r.accentName, GNOME_ACCENTS, 'blue'),
    contrast: r.contrast === 'high' ? 'high' : 'normal',
    reducedMotion: r.reducedMotion === true,
    font: font(r.font, 'Adwaita Sans'),
    monospaceFont: font(r.monospaceFont, 'Adwaita Mono'),
    buttonLayout: { start: buttons(layout.start), end: buttons(layout.end) },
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

export function fontFamilyCss(name: string, kind: 'sans' | 'mono'): string {
  return kind === 'mono' ? `"${name}", monospace` : `"${name}", system-ui, sans-serif`
}

export interface PageEnv {
  platform: Platform
  shell: ShellAppearance | null
  prefersDark: boolean
  highContrast: boolean
  reducedMotion: boolean
  focused: boolean
}

export function attributesFor(env: PageEnv): Record<string, string | null> {
  const s = env.shell
  return {
    'data-platform': env.platform,
    'data-shell': s ? 'desktop' : 'browser',
    'data-color-scheme': (s ? s.colorScheme === 'dark' : env.prefersDark) ? 'dark' : 'light',
    'data-accent': s ? s.accentName : 'blue',
    'data-contrast': (s ? s.contrast === 'high' : env.highContrast) ? 'high' : 'normal',
    'data-reduced-motion': (s ? s.reducedMotion : false) || env.reducedMotion ? '' : null,
    'data-window-state': s ? s.windowState : null,
    'data-backdrop': (s ? s.focused : env.focused) ? null : '',
  }
}

export const shellState = writable<ShellAppearance | null>(null)
export const windowControlsReady = writable(false)

export type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

export type ShellWindow = Window & {
  __LEOPOSTA_SHELL__?: unknown
  __TAURI_INTERNALS__?: { invoke?: Invoke }
  __leopostaShellUpdate?: (payload: unknown) => void
}

export function tauriInvoke(win: Window = window): Invoke | null {
  const internals = (win as ShellWindow).__TAURI_INTERNALS__
  return typeof internals?.invoke === 'function' ? internals.invoke.bind(internals) : null
}

export type WindowAction = 'drag' | 'minimize' | 'toggle-maximize' | 'close' | 'menu' | 'lower'

export async function windowAction(action: WindowAction, win: Window = window): Promise<boolean> {
  const invoke = tauriInvoke(win)
  if (!invoke) return false
  return (await invoke('window_action', { action })) === true
}

export interface SavedDownload {
  id: number
  name: string
  folder: string
}

export async function saveToDownloads(blob: Blob, filename: string, win: Window = window, dir: string | null = null): Promise<SavedDownload> {
  const invoke = tauriInvoke(win)
  if (!invoke) throw new Error('not in the desktop app')
  const data = encodeBase64(new Uint8Array(await blob.arrayBuffer()))
  const saved = await invoke('save_download', { name: filename, data, dir }) as SavedDownload
  return { id: saved.id, name: saved.name, folder: typeof saved.folder === 'string' ? saved.folder : '' }
}

export async function pickFolder(start: string, win: Window = window): Promise<string | null> {
  const invoke = tauriInvoke(win)
  if (!invoke) throw new Error('not in the desktop app')
  const chosen = await invoke('pick_folder', { start: start || null })
  return typeof chosen === 'string' && chosen ? chosen : null
}

export async function relaunchApp(win: Window = window): Promise<void> {
  const invoke = tauriInvoke(win)
  if (!invoke) throw new Error('not in the desktop app')
  await invoke('relaunch', {})
}

export async function setSpellcheck(enabled: boolean, language: string, win: Window = window): Promise<void> {
  const invoke = tauriInvoke(win)
  if (invoke) await invoke('set_spellcheck', { enabled, language })
}

export async function openDownload(id: number, win: Window = window): Promise<void> {
  const invoke = tauriInvoke(win)
  if (invoke) await invoke('open_download', { id })
}

export interface MediaQueryLike {
  readonly matches: boolean
  addEventListener?: (type: 'change', listener: () => void) => void
  removeEventListener?: (type: 'change', listener: () => void) => void
}

interface StartOptions {
  matchMedia?: (q: string) => MediaQueryLike
  hasFocus?: () => boolean
}

const Q_DARK = '(prefers-color-scheme: dark)'
const Q_CONTRAST = '(prefers-contrast: more)'
const Q_MOTION = '(prefers-reduced-motion: reduce)'

export function startPlatform(win: Window = window, opts: StartOptions = {}): () => void {
  const root = win.document.documentElement
  const mm = opts.matchMedia ?? (typeof win.matchMedia === 'function' ? win.matchMedia.bind(win) : undefined)
  const query = (q: string) => mm?.(q)
  const w = win as ShellWindow
  let shell = sanitizeShell(w.__LEOPOSTA_SHELL__)
  const platform = detectPlatform(win.navigator as never, win.location?.search || '', shell?.platform)
  let focused = opts.hasFocus ? opts.hasFocus() : (win.document.hasFocus?.() ?? true)

  function apply() {
    const attrs = attributesFor({
      platform,
      shell,
      prefersDark: !!query(Q_DARK)?.matches,
      highContrast: !!query(Q_CONTRAST)?.matches,
      reducedMotion: !!query(Q_MOTION)?.matches,
      focused,
    })
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null) root.removeAttribute(k)
      else if (root.getAttribute(k) !== v) root.setAttribute(k, v)
    }
    if (shell) {
      root.style.setProperty('--shell-font-family', fontFamilyCss(shell.font.family, 'sans'))
      root.style.setProperty('--shell-monospace-font-family', fontFamilyCss(shell.monospaceFont.family, 'mono'))
      root.style.setProperty('--shell-font-size', `${shell.font.sizePt}pt`)
    }
    shellState.set(shell)
  }

  const onMedia = () => apply()
  const lists = [Q_DARK, Q_CONTRAST, Q_MOTION].map((q) => query(q)).filter((l): l is MediaQueryLike => !!l)
  for (const l of lists) l.addEventListener?.('change', onMedia)
  const onFocus = () => { focused = true; apply() }
  const onBlur = () => { focused = false; apply() }
  win.addEventListener('focus', onFocus)
  win.addEventListener('blur', onBlur)
  w.__leopostaShellUpdate = (p: unknown) => {
    const next = sanitizeShell(p)
    if (!next) return
    shell = next
    apply()
  }
  apply()

  let alive = true
  windowControlsReady.set(false)
  const invoke = tauriInvoke(win)
  if (shell?.windowControls && invoke) {
    invoke('window_action', { action: 'probe' }).then(
      (ok) => { if (alive) windowControlsReady.set(ok === true) },
      (e) => { console.warn('[leoposta] window controls unavailable:', e) },
    )
  }

  return () => {
    alive = false
    for (const l of lists) l.removeEventListener?.('change', onMedia)
    win.removeEventListener('focus', onFocus)
    win.removeEventListener('blur', onBlur)
    delete w.__leopostaShellUpdate
    windowControlsReady.set(false)
  }
}
