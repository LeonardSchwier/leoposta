import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'

const markdown = new MarkdownIt({ html: false, breaks: true }).disable('image')
const block = new Set(['heading_open', 'bullet_list_open', 'ordered_list_open', 'blockquote_open', 'fence', 'table_open'])
const inline = new Set(['strong_open', 'em_open', 's_open', 'code_inline', 'link_open'])

export function markdownBody(text: string): string | null {
  if (!text || text.length > 200_000) return null
  const env = {}
  const tokens = markdown.parse(text, env)
  if (!tokens.some(t => block.has(t.type) || t.children?.some(c => inline.has(c.type)))) return null
  const single = tokens.length === 3 && tokens[0].type === 'paragraph_open'
  const html = single ? markdown.renderer.renderInline(tokens[1].children ?? [], markdown.options, env)
    : markdown.renderer.render(tokens, markdown.options, env)
  return cleanBody(html.trimEnd().replace(/>\n/g, '>'))
}

export function plainHtml(text: string): string {
  const box = document.createElement('div')
  box.textContent = text.replace(/\t/g, '    ')
  return box.innerHTML
    .replace(/^ /gm, '&nbsp;')
    .replace(/ {2}/g, ' &nbsp;')
    .replace(/\r?\n/g, '<br>')
}

const QUOTE_STYLE = 'margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex'

const SIZES = new Set(['small', 'large', 'x-large'])

const properties = ['font-weight', 'font-style', 'text-decoration-line', 'color', 'background-color', 'text-align']

export function cleanBody(html: string): string {
  if (!html) return ''
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['a','b','blockquote','br','caption','code','del','div','em','h1','h2','h3','h4','h5','h6',
      'hr','i','ins','li','mark','ol','p','pre','s','small','span','strike','strong','sub','sup','table',
      'tbody','td','tfoot','th','thead','tr','u','ul'],
    ALLOWED_ATTR: ['href', 'style', 'start', 'colspan', 'rowspan'],
    ADD_URI_SAFE_ATTR: ['start', 'colspan', 'rowspan'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:|tel:)\S+$/i
  })
  if (!fragment || (!fragment.textContent?.trim() && !fragment.querySelector('br,hr'))) return ''
  for (const node of fragment.querySelectorAll('[start],[colspan],[rowspan]')) {
    for (const attr of ['start', 'colspan', 'rowspan']) {
      if (!/^\d{1,6}$/.test(node.getAttribute(attr) || '')) node.removeAttribute(attr)
    }
  }
  for (const node of fragment.querySelectorAll<HTMLElement>('[style]')) {
    const css = node.style
    if (css.whiteSpace.startsWith('pre') && !node.closest('pre')) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      const lines: Text[] = []
      while (walker.nextNode()) {
        const text = walker.currentNode as Text
        if (text.data.includes('\n') && !text.parentElement?.closest('pre')) lines.push(text)
      }
      for (const text of lines) {
        const parts = text.data.split('\n')
        const lineBreaks = document.createDocumentFragment()
        parts.forEach((part, i) => {
          if (i) lineBreaks.append(document.createElement('br'))
          lineBreaks.append(part)
        })
        text.replaceWith(lineBreaks)
      }
    }
    const safe = document.createElement('span').style
    for (const prop of properties) {
      const value = css.getPropertyValue(prop)
      if (value && value !== 'transparent' && !/var\(|url\(|expression|\\/i.test(value)) safe.setProperty(prop, value)
    }
    if (SIZES.has(css.fontSize)) safe.fontSize = css.fontSize
    if (css.textDecoration.includes('underline')) safe.textDecorationLine = 'underline'
    if (css.textDecoration.includes('line-through')) safe.textDecorationLine = 'line-through'
    if (safe.cssText) node.setAttribute('style', safe.cssText)
    else node.removeAttribute('style')
  }
  for (const node of fragment.querySelectorAll('s, strike')) {
    const del = document.createElement('del')
    while (node.firstChild) del.append(node.firstChild)
    node.replaceWith(del)
  }
  for (const quote of fragment.querySelectorAll('blockquote')) quote.setAttribute('style', QUOTE_STYLE)
  const box = document.createElement('div')
  box.append(fragment)
  return box.innerHTML
}

const BLOCK = 'p,div,li,tr,blockquote,pre,h1,h2,h3,h4,h5,h6,ul,ol,table,hr'

function breaksLine(node: Node | null, parent: Element | null, box: HTMLElement): boolean {
  if (node) return node instanceof Element && node.matches(BLOCK + ',br')
  return !parent || parent === box || parent.matches(BLOCK + ',td,th')
}

function collapseSpace(box: HTMLElement): void {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) texts.push(walker.currentNode as Text)
  for (const text of texts) {
    if (text.parentElement?.closest('pre')) {
      text.data = text.data.replace(/ /g, '\u00a0')
      continue
    }
    text.data = text.data.replace(/[ \t\n\r\f]+/g, ' ')
    const parent = text.parentElement
    if (text.data === ' ' && (breaksLine(text.previousSibling, parent, box) || breaksLine(text.nextSibling, parent, box))) text.remove()
  }
}

export function textAlternative(cleanHtml: string): string {
  const box = document.createElement('div')
  box.innerHTML = cleanHtml
  collapseSpace(box)
  for (const link of box.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href')!
    const label = link.textContent.trim()
    if (label && label !== href) link.append(' <' + href + '>')
  }
  for (const list of box.querySelectorAll('ol,ul')) {
    let n = Number(list.getAttribute('start') ?? 1)
    for (const item of list.querySelectorAll(':scope > li')) {
      let first: Element = item
      while (first.firstChild instanceof Element && first.firstChild.matches('p,div')) first = first.firstChild
      first.prepend(list.tagName === 'OL' ? n++ + '. ' : '- ')
    }
  }
  for (const cell of box.querySelectorAll('td + td, th + th, td + th, th + td')) cell.prepend('\t')
  for (const br of box.querySelectorAll('br')) br.replaceWith('\n')
  const blocks = Array.from(box.querySelectorAll('p,div,li,tr,blockquote,pre,h1,h2,h3,h4,h5,h6,ul,ol'))
  for (const block of blocks.toReversed()) {
    if (!block.matches('ul,ol') && !block.textContent.endsWith('\n')) block.append('\n')
  }
  for (const block of blocks) {
    if (block.previousSibling && !block.previousSibling.textContent?.endsWith('\n')) block.before('\n')
  }
  for (const paragraph of box.querySelectorAll('p')) {
    if (paragraph.nextElementSibling) paragraph.append('\n')
  }
  for (const quote of Array.from(box.querySelectorAll('blockquote')).reverse()) {
    const lines = quote.textContent.trimEnd().split('\n')
    quote.textContent = lines.map((line) => {
      const text = line.replace(/^ +| +$/g, '')
      return text.startsWith('>') ? '>' + text : text ? '> ' + text : '>'
    }).join('\n') + '\n'
  }
  return box.textContent.replace(/^ +| +$/gm, '').replace(/\u00a0/g, ' ').trimEnd()
}
