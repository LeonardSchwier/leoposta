const KEEP = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'b', 'strong', 'i', 'em', 'sub', 'sup', 'del', 'ins', 'mark', 'figure', 'figcaption'])
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption'])
const BLOCKS = new Set(['div', 'center', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'address', 'dl', 'dt', 'dd', 'details', 'summary'])
const DROP = new Set(['script', 'style', 'head', 'title', 'meta', 'link', 'base', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'option', 'svg', 'math', 'template', 'noscript', 'audio', 'video', 'canvas'])
const CELLS = new Set(['td', 'th'])
const SAFE_HREF = /^(?:https?:|mailto:|tel:)/i
const SAFE_SRC = /^(?:https?:|cid:|data:image\/)/i
const REMOTE = /^https?:/i

function browserUrl(raw: string): string {
  let s = ''
  for (const c of raw) if (c !== '\t' && c !== '\n' && c !== '\r') s += c
  let start = 0
  let end = s.length
  while (start < end && s.charCodeAt(start) <= 0x20) start++
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--
  return s.slice(start, end)
}

function zero(value: string): boolean {
  const n = parseFloat(value)
  return !Number.isNaN(n) && n === 0
}

function hiddenByStyle(style: string): boolean {
  let clipped = false
  let overflowHidden = false
  for (const decl of style.toLowerCase().split(';')) {
    const colon = decl.indexOf(':')
    if (colon < 0) continue
    const prop = decl.slice(0, colon).trim()
    const value = decl.slice(colon + 1).replace('!important', '').trim()
    if (prop === 'display' && value === 'none') return true
    if (prop === 'visibility' && value === 'hidden') return true
    if ((prop === 'opacity' || prop === 'font-size') && zero(value)) return true
    if ((prop === 'height' || prop === 'max-height' || prop === 'width' || prop === 'max-width') && zero(value)) clipped = true
    if (prop === 'overflow' && value === 'hidden') overflowHidden = true
  }
  return clipped && overflowHidden
}

function hidden(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true
  const style = el.getAttribute('style')
  return !!style && hiddenByStyle(style)
}

function dataTables(root: DocumentFragment): Set<Element> {
  const found = new Set<Element>()
  const stack: [Node, Element | null][] = [[root, null]]
  while (stack.length) {
    const [node, table] = stack.pop()!
    for (const child of Array.from(node.childNodes)) {
      if (!(child instanceof Element)) continue
      const tag = child.tagName.toLowerCase()
      if (tag === 'th' && table) found.add(table)
      stack.push([child, tag === 'table' ? child : table])
    }
  }
  return found
}

function link(el: Element): HTMLAnchorElement | null {
  const href = browserUrl(el.getAttribute('href') || '')
  if (!SAFE_HREF.test(href)) return null
  const a = document.createElement('a')
  a.setAttribute('href', href)
  a.setAttribute('target', '_blank')
  a.setAttribute('rel', 'noopener noreferrer')
  const title = el.getAttribute('title')
  if (title) a.setAttribute('title', title)
  return a
}

function image(el: Element): HTMLImageElement | null {
  const img = document.createElement('img')
  const src = browserUrl(el.getAttribute('src') || '')
  const remote = browserUrl(el.getAttribute('data-remote-src') || '')
  if (SAFE_SRC.test(src)) img.setAttribute('src', src)
  else if (REMOTE.test(remote)) img.setAttribute('data-remote-src', remote)
  else return null
  for (const name of ['alt', 'title']) {
    const v = el.getAttribute(name)
    if (v) img.setAttribute(name, v)
  }
  return img
}

export function safeView(html: string): string {
  if (!html) return ''
  const template = document.createElement('template')
  template.innerHTML = html
  const keepTables = dataTables(template.content)
  const out = document.createElement('div')
  const stack: [Node, Element, boolean][] = []
  const pushChildren = (node: Node, parent: Element, data: boolean) => {
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push([node.childNodes[i], parent, data])
  }
  pushChildren(template.content, out, false)
  while (stack.length) {
    const [child, parent, inData] = stack.pop()!
    if (child.nodeType === Node.TEXT_NODE) {
      parent.appendChild(document.createTextNode(child.textContent || ''))
      continue
    }
    if (!(child instanceof Element)) continue
    const tag = child.tagName.toLowerCase()
    if (DROP.has(tag) || hidden(child)) continue
    let target: Element = parent
    const data = tag === 'table' ? keepTables.has(child) : inData
    if (tag === 'img') {
      const img = image(child)
      if (img) parent.appendChild(img)
      continue
    }
    if (tag === 'a') {
      const a = link(child)
      if (a) target = parent.appendChild(a)
    } else if (KEEP.has(tag) || (TABLE_PARTS.has(tag) && data)) {
      target = parent.appendChild(document.createElement(tag))
      const start = child.getAttribute('start')
      if (tag === 'ol' && start && /^\d{1,6}$/.test(start)) target.setAttribute('start', start)
    } else if (TABLE_PARTS.has(tag) || BLOCKS.has(tag)) {
      target = parent.appendChild(document.createElement('div'))
      if (CELLS.has(tag)) parent.appendChild(document.createTextNode(' '))
    }
    pushChildren(child, target, data)
  }
  return out.innerHTML
}
