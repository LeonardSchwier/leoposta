import { encodeBase64 } from './attachments'
import { writable } from 'svelte/store'
import { detectPlatform, type Platform } from './platform'
import {
  applyShellAppearance,
  fontFamilyCss,
  sanitizeShellAppearance,
  type ShellAppearance as ContractShellAppearance,
  type ShellFont,
  type WindowButton,
  type WindowState,
} from '@leonardschwier/leoforma'

export type TitlebarAction = 'toggle-maximize' | 'minimize' | 'lower' | 'menu' | 'none'
export type { WindowButton, WindowState, ShellFont }

export interface LeopostaShell {
  platform: 'linux' | 'macos'
  desktop: 'gnome' | 'kde' | 'other'
  accentRgb: [number, number, number] | null
  titlebarActions: { double: TitlebarAction; middle: TitlebarAction; right: TitlebarAction }
  overlayScrolling: boolean
  windowControls: boolean
}

export type ShellAppearance = ContractShellAppearance & LeopostaShell

const ACTIONS: readonly TitlebarAction[] = ['toggle-maximize', 'minimize', 'lower', 'menu', 'none']
const DESKTOPS: readonly LeopostaShell['desktop'][] = ['gnome', 'kde', 'other']

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

function record(v: unknown): Record<string, unknown> {
  return (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
}

export function sanitizeShell(raw: unknown): ShellAppearance | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.platform !== 'linux' && r.platform !== 'macos') return null
  const shared = sanitizeShellAppearance(raw)
  if (!shared) return null
  const actions = record(r.titlebarActions)
  const rgb = Array.isArray(r.accentRgb) && r.accentRgb.length === 3 && r.accentRgb.every((c) => typeof c === 'number' && c >= 0 && c <= 1)
    ? (r.accentRgb as [number, number, number]) : null
  return {
    ...shared,
    platform: r.platform,
    desktop: oneOf(r.desktop, DESKTOPS, 'other'),
    accentRgb: rgb,
    titlebarActions: {
      double: oneOf(actions.double, ACTIONS, 'none'),
      middle: oneOf(actions.middle, ACTIONS, 'none'),
      right: oneOf(actions.right, ACTIONS, 'none'),
    },
    overlayScrolling: r.overlayScrolling !== false,
    windowControls: r.windowControls === true,
  }
}

export { fontFamilyCss }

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
    'data-theme': (s ? s.colorScheme === 'dark' : env.prefersDark) ? 'dark' : 'light',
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
    if (shell) applyShellAppearance(root, { ...shell, reducedMotion: shell.reducedMotion || !!query(Q_MOTION)?.matches })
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
