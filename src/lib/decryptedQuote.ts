import { plainHtml, textAlternative } from './composePaste'
import { htmlToText, quoteOriginal, quoteOriginalHtml, type Original, type ReplyMode } from './reply'

const RUN = 4
const FORWARD_START = /^-+ Forwarded message -+$/
export const QUOTE_ATTRIBUTE = 'data-decrypted-quote'

const words = (text: string) => text.toLowerCase().split(/[\s>]+/).filter(Boolean)
const lineKey = (line: string) => words(line).join(' ')

function runs(text: string): string[] {
  const w = words(text)
  if (w.length <= RUN) return w.length ? [w.join(' ')] : []
  return w.slice(RUN - 1).map((_, i) => w.slice(i, i + RUN).join(' '))
}

export interface DecryptedQuote {
  isIn: (text: string) => boolean
  withoutLines: (text: string) => string
  withoutQuote: (text: string) => string
}

export function decryptedQuote(original: Original, mode: ReplyMode): DecryptedQuote {
  const sources = [original.body, original.bodyHtml ? htmlToText(original.bodyHtml) : ''].filter((t) => t && t.trim())
  const secret = new Set(sources.flatMap(runs))
  const formatted = quoteOriginalHtml(original, mode)
  const quoted = new Set([quoteOriginal(original, mode), formatted ? textAlternative(formatted) : '']
    .flatMap((t) => t.split('\n')).map(lineKey).filter(Boolean))
  const attribution = lineKey(quoteOriginal(original, mode).split('\n')[0])
  const withoutLines = (text: string) => text.split('\n').filter((l) => !quoted.has(lineKey(l))).join('\n').trim()

  return {
    withoutLines,
    isIn(text) {
      const lines = text.split('\n')
      if (lines.some((l) => FORWARD_START.test(l.trim()) || (/^\s*>/.test(l) && lineKey(l)))) return true
      if (runs(text).some((r) => secret.has(r))) return true
      const all = ` ${words(text).join(' ')} `
      return sources.some((s) => words(s).length <= RUN && all.includes(` ${words(s).join(' ')} `))
    },
    withoutQuote(text) {
      const lines = text.split('\n')
      const start = lines.findIndex((l) => FORWARD_START.test(l.trim()))
      if (start >= 0) return [lines.slice(0, start).join('\n').trimEnd(), withoutLines(lines.slice(start).join('\n'))].filter(Boolean).join('\n\n')
      return lines.filter((l) => !/^\s*>/.test(l) && lineKey(l) !== attribution).join('\n').trimEnd()
    }
  }
}

export function removeQuoteNodes(editor: HTMLElement, quote: DecryptedQuote): void {
  for (const node of editor.querySelectorAll(`[${QUOTE_ATTRIBUTE}]`)) {
    const own = quote.withoutLines(textAlternative(node.innerHTML)).replace(/^> ?/gm, '').trim()
    if (!own) { node.remove(); continue }
    const kept = document.createElement('div')
    kept.innerHTML = plainHtml(own)
    node.replaceWith(kept)
  }
}

export function hasQuoteNodes(editor: HTMLElement): boolean {
  return [...editor.querySelectorAll(`[${QUOTE_ATTRIBUTE}]`)].some((n) => n.textContent?.trim())
}
