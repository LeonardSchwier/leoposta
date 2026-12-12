export type RefreshMode = 'instant' | '5m' | '15m' | '60m' | 'off'

import { every, stopEvery, type TimerHandle } from './lib/debounce'
import { MailAPI } from './api'

const REFRESH_MS: Record<Exclude<RefreshMode, 'instant' | 'off'>, number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '60m': 60 * 60_000,
}

export function intervalMs(mode: RefreshMode): number | null {
  if (mode === 'instant' || mode === 'off') return null
  return REFRESH_MS[mode]
}

const MODES: readonly RefreshMode[] = ['instant', '5m', '15m', '60m', 'off']
const STORAGE_KEY = 'leoposta:refreshInterval'

export function isTypingFocused(): boolean {
  const el = document.activeElement
  if (!el || el === document.body) return false
  const node = el as HTMLElement
  if (
    node.tagName === 'INPUT' ||
    node.tagName === 'TEXTAREA' ||
    node.tagName === 'SELECT' ||
    node.isContentEditable ||
    node.getAttribute('contenteditable') === 'true'
  ) {
    return true
  }
  const inner = node.querySelector?.('input, textarea, select, [contenteditable="true"]')
  return inner !== null
}

export function runRefreshTick(onTick: () => void): void {
  if (!isTypingFocused()) onTick()
}

const WATCHDOG_MS = 15_000
const STREAM_CLOSED = 2

let eventSource: EventSource | null = null
let timer: TimerHandle | null = null
let current: RefreshMode = 'off'
let stopResumeWatch: (() => void) | null = null
let lastBeat = 0
let hadStream = false

function teardown(): void {
  if (eventSource) {
    eventSource.close()
    eventSource = null
  }
  if (timer !== null) {
    stopEvery(timer)
    timer = null
  }
  if (stopResumeWatch) {
    stopResumeWatch()
    stopResumeWatch = null
  }
  hadStream = false
}

export function getRefreshMode(): RefreshMode {
  return current
}

function openStream(idleUrl: string, onTick: () => void): void {
  if (eventSource) eventSource.close()
  const es = new EventSource(idleUrl)
  es.addEventListener('mailbox-update', () => runRefreshTick(onTick))
  es.addEventListener('ready', () => {
    if (hadStream) runRefreshTick(onTick)
    hadStream = true
  })
  eventSource = es
}

function watchInstant(idleUrl: string, onTick: () => void): () => void {
  openStream(idleUrl, onTick)
  lastBeat = Date.now()
  const streamIsDead = () => !eventSource || eventSource.readyState === STREAM_CLOSED
  const reopenIfStale = (force: boolean) => {
    const slept = Date.now() - lastBeat > WATCHDOG_MS * 2
    lastBeat = Date.now()
    if (force || slept || streamIsDead()) {
      hadStream = true
      openStream(idleUrl, onTick)
    }
  }
  const onVisible = () => { if (document.visibilityState !== 'hidden') reopenIfStale(false) }
  const onFocus = () => reopenIfStale(false)
  const onOnline = () => reopenIfStale(true)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onFocus)
  window.addEventListener('pageshow', onFocus)
  window.addEventListener('online', onOnline)
  stopResumeWatch = () => {
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('pageshow', onFocus)
    window.removeEventListener('online', onOnline)
  }
  return () => reopenIfStale(false)
}

export function startRefresh(
  mode: RefreshMode,
  onTick: () => void,
  idleUrl: string = MailAPI.idle()
): void {
  teardown()
  current = mode
  if (mode === 'off') return
  let ms: number | null = WATCHDOG_MS
  let fn: () => void
  if (mode === 'instant') {
    fn = watchInstant(idleUrl, onTick)
  } else {
    ms = intervalMs(mode)
    fn = () => runRefreshTick(onTick)
  }
  if (ms !== null) timer = every(ms, fn)
}

export function stopRefresh(): void {
  teardown()
  current = 'off'
}

export function loadPersistedRefreshMode(storage: Storage = globalThis.localStorage): RefreshMode {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (raw && (MODES as readonly string[]).includes(raw)) return raw as RefreshMode
  } catch {
  }
  return 'instant'
}

export function saveRefreshMode(mode: RefreshMode, storage: Storage = globalThis.localStorage): void {
  try {
    storage.setItem(STORAGE_KEY, mode)
  } catch {
  }
}
