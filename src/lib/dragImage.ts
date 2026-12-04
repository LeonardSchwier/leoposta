// The drag preview for message rows (MessageList → sidebar folder).
//
// Without this the browser snapshots the whole row (≈ 500×76 px). WebKitGTK,
// the desktop app's engine, renders that snapshot at 1× and scales it, so the
// preview was huge and blurry. Instead we hand `setDragImage` a small DOM chip:
// a vector envelope, the subject and, for a multi-selection, a count badge.
// DOM + SVG is rasterised by the engine at the screen's device pixel ratio, so
// it stays crisp on HiDPI screens in Chromium and WebKitGTK alike.
//
// The chip lives in the document only for the length of the drag (engines
// snapshot it after `dragstart` returns, WebKit possibly later), positioned off
// screen by the `.lp-drag-image` rule in app.css.

export const DRAG_IMAGE_CLASS = 'lp-drag-image'
const MAX_TITLE = 56
// Pointer position inside the chip: on its top-left corner, so the chip
// trails the pointer like a native file drag and never hides the drop target.
const OFFSET_X = 10
const OFFSET_Y = 10
const SVG_NS = 'http://www.w3.org/2000/svg'

export interface DragImageInput {
  subject?: string | null
  count: number
  /** CSS zoom for the chip, from dragImageScale(). Default 1. */
  scale?: number
}

/**
 * WebKitGTK (the desktop app's engine, GTK3 port) rasterises the drag image at
 * the device pixel ratio but hands GTK the bitmap without its scale, so on a
 * HiDPI (or fractionally scaled) screen every drag image shows `dpr` times too
 * large. Measured under GDK_SCALE=2: the default row snapshot came out 1000 px
 * wide. Shrinking the chip by 1/dpr there makes it show at its real size.
 * Chromium, Firefox and Safari scale drag images correctly: 1.
 */
export function dragImageScale(userAgent: string, devicePixelRatio: number): number {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 1) return 1
  const webkitGtk = /AppleWebKit/.test(userAgent) && /(Linux|X11)/.test(userAgent) &&
    !/(Chrome|Chromium|Edg|Android)/.test(userAgent)
  return webkitGtk ? 1 / devicePixelRatio : 1
}

export function dragImageLabel(subject: string | null | undefined, count: number): { title: string; badge: string | null } {
  let title = String(subject ?? '').replace(/\s+/g, ' ').trim() || '(no subject)'
  if (title.length > MAX_TITLE) title = title.slice(0, MAX_TITLE - 1).trimEnd() + '…'
  const n = Math.floor(count)
  const badge = n > 1 ? (n > 999 ? '999+' : String(n)) : null
  return { title, badge }
}

function envelopeIcon(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('class', 'lp-drag-image__icon')
  svg.setAttribute('aria-hidden', 'true')
  const rect = doc.createElementNS(SVG_NS, 'rect')
  for (const [k, v] of Object.entries({ x: '2.5', y: '4.5', width: '15', height: '11', rx: '2.2' })) rect.setAttribute(k, v)
  const flap = doc.createElementNS(SVG_NS, 'path')
  flap.setAttribute('d', 'M3.2 5.6 10 10.6l6.8-5')
  for (const el of [rect, flap]) {
    el.setAttribute('fill', 'none')
    el.setAttribute('stroke', 'currentColor')
    el.setAttribute('stroke-width', '1.5')
    el.setAttribute('stroke-linejoin', 'round')
    el.setAttribute('stroke-linecap', 'round')
    svg.appendChild(el)
  }
  return svg
}

/** The chip element (not yet in the document). Subject is set as text, never HTML. */
export function buildDragImage(doc: Document, input: DragImageInput): HTMLElement {
  const { title, badge } = dragImageLabel(input.subject, input.count)
  const root = doc.createElement('div')
  root.className = DRAG_IMAGE_CLASS + (badge ? ` ${DRAG_IMAGE_CLASS}--stack` : '')
  root.setAttribute('aria-hidden', 'true')
  const chip = doc.createElement('span')
  chip.className = 'lp-drag-image__chip'
  chip.appendChild(envelopeIcon(doc))
  const text = doc.createElement('span')
  text.className = 'lp-drag-image__title'
  text.textContent = title
  chip.appendChild(text)
  if (badge) {
    const b = doc.createElement('span')
    b.className = 'lp-drag-image__badge'
    b.textContent = badge
    chip.appendChild(b)
  }
  root.appendChild(chip)
  return root
}

type DragImageTarget = Pick<DataTransfer, 'setDragImage'>

/**
 * Mount the chip and use it as the drag image. Returns the cleanup to call on
 * `dragend`. Any earlier chip (a drag whose `dragend` never came) is removed
 * first. When the engine has no `setDragImage` or refuses the element, the
 * browser's default image is used and nothing is left in the document.
 */
export function attachMessageDragImage(dt: DragImageTarget | null | undefined, doc: Document, input: DragImageInput): () => void {
  for (const stale of doc.querySelectorAll('.' + DRAG_IMAGE_CLASS)) stale.remove()
  if (!dt || typeof dt.setDragImage !== 'function') return () => {}
  const el = buildDragImage(doc, input)
  const scale = input.scale && Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1
  if (scale !== 1) el.style.zoom = String(scale)
  doc.body.appendChild(el)
  try {
    dt.setDragImage(el, OFFSET_X * scale, OFFSET_Y * scale)
  } catch {
    el.remove()
    return () => {}
  }
  return () => el.remove()
}
