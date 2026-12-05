import DOMPurify from 'dompurify'

const purify = DOMPurify(window)
let allowRemote = false

const URL_IGNORED = /[\u0000-\u0020\u007f-\u009f\u00a0\u1680\u180e\u2000-\u2029\u205f\u3000\ufeff]/g
const LOCAL_IMAGE = /^(?:cid:|data:)/i

purify.addHook('afterSanitizeAttributes', (node: Element) => {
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
  }
})

const CONFIG = {
  ALLOWED_TAGS: [
    'a','b','blockquote','br','caption','code','div','em','h1','h2','h3','h4','h5','h6',
    'hr','i','img','li','ol','p','pre','small','span','strong','sub','sup','table',
    'tbody','td','tfoot','th','thead','tr','u','ul','del','ins','mark','figure','figcaption'
  ],
  ALLOWED_ATTR: [
    'align','alt','bgcolor','border','cellpadding','cellspacing','colspan','color','dir',
    'face','height','href','hreflang','lang','rel','role','scope','shape','size','span',
    'src','start','style','summary','target','title','valign','width','data-remote-src'
  ],
  FORBID_CONTENTS: ['style'],
  ADD_ATTR: ['target', 'rel'],
  FORBID_ATTR: ['srcset'],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|cid:)\S*$/i
}

export function sanitizeHtml(html: string, opts: { allowRemoteImages?: boolean } = {}): string {
  if (!html) return ''
  allowRemote = !!opts.allowRemoteImages
  try {
    return (purify.sanitize(html, CONFIG as any) as unknown as string) || ''
  } finally {
    allowRemote = false
  }
}

export function hasRemoteImages(html: string): boolean {
  if (!html) return false
  const probe = document.createElement('div')
  probe.innerHTML = sanitizeHtml(html)
  return probe.querySelector('img[data-remote-src]') !== null
}
