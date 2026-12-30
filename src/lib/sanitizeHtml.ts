import DOMPurify, { type Config } from 'dompurify'
import { isTrackingImage } from './trackers'

const purify = DOMPurify(window)
let allowRemote = false
let blockTrackers = false
let trackersRemoved = 0

purify.addHook('uponSanitizeElement', (node: Node) => {
  if (!blockTrackers || !(node instanceof Element) || node.tagName !== 'IMG') return
  const info = { src: node.getAttribute('src') || '', width: node.getAttribute('width'), height: node.getAttribute('height'), style: node.getAttribute('style') }
  if (isTrackingImage(info)) {
    node.parentNode?.removeChild(node)
    trackersRemoved++
  }
})

const URL_IGNORED = /[\u0000-\u0020\u007f-\u009f\u00a0\u1680\u180e\u2000-\u2029\u205f\u3000\ufeff]/g
const USES_VARIABLE = /var\s*\(/i
const LOCAL_IMAGE = /^(?:cid:|data:)/i

purify.addHook('afterSanitizeAttributes', (node: Element) => {
  const start = node.getAttribute?.('start')
  if (start != null && (node.tagName !== 'OL' || !/^\d{1,6}$/.test(start))) node.removeAttribute('start')
  if (node.tagName === 'A') {
    node.setAttribute('rel', 'noopener noreferrer')
    if (node.hasAttribute('href')) node.setAttribute('target', '_blank')
    else node.removeAttribute('target')
  }
  if (!allowRemote && node.tagName === 'IMG' && node.hasAttribute('src')) {
    const src = (node.getAttribute('src') || '').replace(URL_IGNORED, '')
    if (!LOCAL_IMAGE.test(src)) {
      node.setAttribute('data-remote-src', src)
      node.removeAttribute('src')
    }
  }
  const style = node.getAttribute?.('style')
  if (style && /url\s*\(|image-set|image\s*\(|expression\s*\(|@import|\\/i.test(style)) {
    node.removeAttribute('style')
  } else if (style && USES_VARIABLE.test(style)) {
    const kept = style.split(';').filter((d) => !USES_VARIABLE.test(d)).join(';')
    if (kept.trim()) node.setAttribute('style', kept)
    else node.removeAttribute('style')
  }
})

const CONFIG: Config = {
  ALLOWED_TAGS: [
    'a','b','blockquote','br','caption','code','div','em','h1','h2','h3','h4','h5','h6',
    'hr','i','img','li','ol','p','pre','small','span','strong','sub','sup','table',
    'tbody','td','tfoot','th','thead','tr','u','ul','del','ins','mark','figure','figcaption'
  ],
  ALLOWED_ATTR: [
    'align','alt','bgcolor','border','cellpadding','cellspacing','colspan','color','dir',
    'face','height','href','hreflang','lang','rel','role','scope','shape','size','span',
    'src','start','style','summary','target','title','valign','width','data-remote-src','hidden'
  ],
  ADD_ATTR: ['target', 'rel'],
  ADD_URI_SAFE_ATTR: ['start'],
  FORBID_ATTR: ['srcset'],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|cid:)\S*$/i
}

export function sanitizeHtml(html: string, opts: { allowRemoteImages?: boolean } = {}): string {
  return sanitizeMail(html, { allowRemoteImages: opts.allowRemoteImages, trackingProtection: false }).html
}

export function sanitizeMail(html: string, opts: { allowRemoteImages?: boolean, trackingProtection?: boolean } = {}): { html: string, trackers: number } {
  if (!html) return { html: '', trackers: 0 }
  allowRemote = !!opts.allowRemoteImages
  blockTrackers = !!opts.trackingProtection
  trackersRemoved = 0
  try {
    return { html: (purify.sanitize(html, CONFIG)) || '', trackers: trackersRemoved }
  } finally {
    allowRemote = false
    blockTrackers = false
  }
}

export function hasRemoteImages(html: string): boolean {
  if (!html) return false
  const probe = document.createElement('div')
  probe.innerHTML = sanitizeHtml(html)
  return probe.querySelector('img[data-remote-src]') !== null
}
