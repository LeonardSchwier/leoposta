export const DRAG_IMAGE_CLASS = 'lp-drag-image'
const MAX_TITLE = 56
const OFFSET_X = 10
const OFFSET_Y = 10
const SVG_NS = 'http://www.w3.org/2000/svg'

export interface DragImageInput {
  subject?: string | null
  count: number
  scale?: number
}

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
