export function computeStartWidth(handleLeft: number, contentLeft: number): number {
  return handleLeft - contentLeft
}

export function clampWidth(w: number, contentWidth: number, min: number, maxFraction: number): number {
  return Math.round(Math.min(contentWidth * maxFraction, Math.max(min, w)))
}

export function isOnNativeScrollbar(el: Element, clientX: number, clientY: number): boolean {
  if (!(el instanceof HTMLElement)) return false
  const rect = el.getBoundingClientRect()
  const vGutter = el.offsetWidth - el.clientWidth - el.clientLeft * 2
  const hGutter = el.offsetHeight - el.clientHeight - el.clientTop * 2
  const x = clientX - rect.left
  const y = clientY - rect.top
  if (vGutter > 0 && x >= el.clientLeft + el.clientWidth && x < el.offsetWidth - el.clientLeft) return true
  if (hGutter > 0 && y >= el.clientTop + el.clientHeight && y < el.offsetHeight - el.clientTop) return true
  return false
}

export interface SplitDragOptions {
  handle: HTMLElement
  container: HTMLElement
  min: number
  maxFraction: number
  onResize: (width: number) => void
  onEnd: () => void
  win?: Window
}

export function beginSplitDrag(e: PointerEvent, opts: SplitDragOptions): (() => void) | null {
  const { handle, container, min, maxFraction, onResize, onEnd } = opts
  const win = opts.win ?? window
  if (e.button !== 0) return null
  if (e.target !== handle) return null
  if (isOnNativeScrollbar(handle, e.clientX, e.clientY)) return null

  e.preventDefault()
  const pointerId = e.pointerId
  const startX = e.clientX
  const contentRect = container.getBoundingClientRect()
  const startW = computeStartWidth(handle.getBoundingClientRect().left, contentRect.left)
  const body = handle.ownerDocument.body

  let done = false
  const end = () => {
    if (done) return
    done = true
    win.removeEventListener('pointermove', onMove)
    win.removeEventListener('pointerup', end)
    win.removeEventListener('pointercancel', end)
    win.removeEventListener('blur', end)
    handle.removeEventListener('lostpointercapture', end)
    try {
      if (pointerId !== undefined && handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId)
    } catch { }
    body.style.cursor = ''
    body.style.userSelect = ''
    onEnd()
  }
  const onMove = (ev: PointerEvent) => {
    if ((ev.buttons & 1) === 0) { end(); return }
    onResize(clampWidth(startW + (ev.clientX - startX), contentRect.width, min, maxFraction))
  }

  win.addEventListener('pointermove', onMove)
  win.addEventListener('pointerup', end)
  win.addEventListener('pointercancel', end)
  win.addEventListener('blur', end)
  handle.addEventListener('lostpointercapture', end)
  try {
    if (pointerId !== undefined) handle.setPointerCapture?.(pointerId)
  } catch { }
  body.style.cursor = 'col-resize'
  body.style.userSelect = 'none'
  return end
}

export interface SplitterOptions {
  container: string
  min: number
  maxFraction: number
  onResize: (width: number) => void
  onEnd: () => void
}

const KEY_STEP = 16
const LARGE_KEY_STEP = 48

export function splitter(handle: HTMLElement, opts: SplitterOptions): { destroy: () => void } {
  const { min, onResize, onEnd } = opts
  const pane = handle.previousElementSibling
  let stopDrag: (() => void) | null = null

  const measure = () => {
    const container = handle.closest<HTMLElement>(opts.container)
    if (!container) return null
    const box = container.getBoundingClientRect()
    const paneMax = pane ? getComputedStyle(pane).maxWidth : ''
    const maxFraction = paneMax.endsWith('%') ? Math.min(opts.maxFraction, parseFloat(paneMax) / 100) : opts.maxFraction
    const width = pane ? Math.round(pane.getBoundingClientRect().width) : computeStartWidth(handle.getBoundingClientRect().left, box.left)
    return { container, maxFraction, contentWidth: box.width, width }
  }

  const announce = (width: number, max: number) => {
    handle.setAttribute('aria-valuemin', String(min))
    handle.setAttribute('aria-valuemax', String(max))
    handle.setAttribute('aria-valuenow', String(width))
    handle.setAttribute('aria-valuetext', `${width} pixels`)
  }

  const sync = () => {
    const m = measure()
    if (!m || m.contentWidth <= 0) return
    const clamped = (w: number) => clampWidth(w, m.contentWidth, min, m.maxFraction)
    announce(clamped(m.width), clamped(Infinity))
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const m = measure()
    if (!m) return
    const step = e.shiftKey ? LARGE_KEY_STEP : KEY_STEP
    const targets: Record<string, number> = { ArrowLeft: m.width - step, ArrowRight: m.width + step, Home: min, End: Infinity }
    if (!Object.hasOwn(targets, e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const width = clampWidth(targets[e.key], m.contentWidth, min, m.maxFraction)
    onResize(width)
    onEnd()
    announce(width, clampWidth(Infinity, m.contentWidth, min, m.maxFraction))
  }

  const onPointerDown = (e: PointerEvent) => {
    stopDrag?.()
    const m = measure()
    if (!m) return
    stopDrag = beginSplitDrag(e, {
      handle,
      container: m.container,
      min,
      maxFraction: m.maxFraction,
      onResize,
      onEnd: () => { onEnd(); sync() },
    })
  }

  handle.tabIndex = 0
  handle.addEventListener('keydown', onKeyDown)
  handle.addEventListener('pointerdown', onPointerDown)
  handle.addEventListener('focus', sync)
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
  const container = handle.closest(opts.container)
  if (observer && container) observer.observe(container)
  if (observer && pane) observer.observe(pane)
  sync()

  return {
    destroy() {
      observer?.disconnect()
      handle.removeEventListener('keydown', onKeyDown)
      handle.removeEventListener('pointerdown', onPointerDown)
      handle.removeEventListener('focus', sync)
      stopDrag?.()
    },
  }
}
