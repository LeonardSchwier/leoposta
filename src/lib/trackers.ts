export interface ImageInfo {
  src: string
  width?: string | null
  height?: string | null
  style?: string | null
}

const TRACKER_PATTERNS: RegExp[] = [
  /\/track\/open(?:\.php)?(?:[/?]|$)/i,
  /\/wf\/open(?:[/?]|$)/i,
  /\/open\.php(?:[/?]|$)/i,
  /\/e1t\/o\//i,
  /(?:^|\.)mailtrack\.io$/i,
  /(?:^|\.)t\.sidekickopen\d*\./i,
  /\/trace\/mail\//i,
  /\/o\.gif(?:[?]|$)/i,
]

function pixels(v: string | null | undefined): number | null {
  if (v == null || v === '') return null
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(v)
  return m ? Number(m[1]) : null
}

function styleValue(style: string, prop: string): string | null {
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':')
    if (i > 0 && decl.slice(0, i).trim().toLowerCase() === prop) return decl.slice(i + 1).trim().toLowerCase()
  }
  return null
}

export function isTrackingImage(img: ImageInfo): boolean {
  const src = (img.src || '').trim()
  if (!/^https?:/i.test(src)) return false
  const style = img.style || ''
  const w = pixels(img.width) ?? pixels(styleValue(style, 'width'))
  const h = pixels(img.height) ?? pixels(styleValue(style, 'height'))
  if (w !== null && h !== null && w <= 2 && h <= 2) return true
  if (styleValue(style, 'display') === 'none' || styleValue(style, 'visibility') === 'hidden') return true
  const opacity = styleValue(style, 'opacity')
  if (opacity !== null && Number(opacity) === 0) return true
  let url: URL
  try { url = new URL(src) } catch { return false }
  return TRACKER_PATTERNS.some((p) => p.test(url.pathname) || p.test(url.hostname))
}
