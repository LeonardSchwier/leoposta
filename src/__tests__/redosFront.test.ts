import { linearTime } from './linearTime'
import { describe, it, expect } from 'vitest'
import { linkify, type Segment } from '../lib/linkify'
import { recipientAddress } from '../lib/recipients'

const OLD_URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\bmailto:[^\s<>"']+|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi
const OLD_TRAILING = /[.,;:!?)\]}'"»”’]+$/
function oldTrim(url: string): string {
  let out = url.replace(OLD_TRAILING, '')
  const opens = (url.match(/\(/g) || []).length
  if (opens && url.slice(out.length).startsWith(')') && (out.match(/\)/g) || []).length < opens) out += ')'
  return out
}
function oldLinkify(text: string): Segment[] {
  const out: Segment[] = []
  let last = 0
  for (const m of text.matchAll(OLD_URL_RE)) {
    const raw = m[0]
    const url = raw.includes('@') && !/^(https?:|www\.|mailto:)/i.test(raw) ? raw : oldTrim(raw)
    if (!url) continue
    const start = m.index ?? 0
    if (start > last) out.push({ text: text.slice(last, start) })
    let href: string
    if (/^www\./i.test(url)) href = `https://${url}`
    else if (/^(https?|mailto):/i.test(url)) href = url
    else href = `mailto:${url}`
    out.push({ text: url, href })
    last = start + url.length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}
function oldRecipientAddress(r: string): string {
  const m = r.match(/<([^>]*)>\s*$/)
  return (m ? m[1] : r).trim()
}

function rng(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
}
const PIECES = ['a', 'B', '1', '_', '.', '-', '+', '%', '@', ' ', '\n', ':', '/', '(', ')', ',', '!', '"', "'", '<', '>', '»',
  'http://', 'https://', 'www.', 'mailto:', 'x.com', 'de', 'HTTP://', 'Www.', '@x.org', 'a@b.test']
function randomText(next: () => number, len: number) {
  let s = ''
  for (let i = 0; i < len; i++) s += PIECES[Math.floor(next() * PIECES.length)]
  return s
}

function linear(label: string, build: (n: number) => () => unknown) {
  const r = linearTime(build)
  expect(r.ok, `${label} is not linear: ${r.detail}`).toBe(true)
}

describe('linkify', () => {
  it('gives the old results on 20 000 random texts', () => {
    const next = rng(42)
    const differ: string[] = []
    for (let i = 0; i < 20_000; i++) {
      const text = randomText(next, 1 + Math.floor(next() * 30))
      if (JSON.stringify(linkify(text)) !== JSON.stringify(oldLinkify(text))) differ.push(text)
    }
    expect(differ).toEqual([])
  })
  it('is linear on worst-case text', () => {
    linear('a.a.', (n) => { const s = 'a.'.repeat(n / 2); return () => linkify(s) })
    linear('a@a.', (n) => { const s = 'a@' + 'a.'.repeat(n / 2) + '1'; return () => linkify(s) })
    linear('))))', (n) => { const s = 'http://x/' + ')'.repeat(n) + 'a'; return () => linkify(s) })
    linear('x@x@', (n) => { const s = 'x@'.repeat(n / 2); return () => linkify(s) })
  })
})

describe('recipientAddress', () => {
  it('gives the old results on 20 000 random strings', () => {
    const next = rng(7)
    const differ: string[] = []
    for (let i = 0; i < 20_000; i++) {
      const s = randomText(next, 1 + Math.floor(next() * 12))
      if (recipientAddress(s) !== oldRecipientAddress(s)) differ.push(s)
    }
    expect(differ).toEqual([])
  })
  it('is linear on a long run of "<"', () => {
    linear('<<<<', (n) => { const s = '<'.repeat(n); return () => recipientAddress(s) })
  })
})

import { stripTags } from '../lib/stripTags'
function oldStripTags(html: string): string {
  let out = ''
  let last = 0
  for (const m of html.matchAll(/<[^>]*>/g)) {
    out += html.slice(last, m.index)
    last = (m.index ?? 0) + m[0].length
  }
  return out + html.slice(last)
}
describe('stripTags (list preview of HTML mail)', () => {
  it('gives the old results on 20 000 random strings', () => {
    const next = rng(99)
    const differ: string[] = []
    for (let i = 0; i < 20_000; i++) {
      const s = randomText(next, 1 + Math.floor(next() * 20))
      if (stripTags(s) !== oldStripTags(s)) differ.push(s)
    }
    expect(differ).toEqual([])
  })
  it('is linear on a mail full of "<"', () => {
    linear('<<<<', (n) => { const s = '<'.repeat(n) + '!'; return () => stripTags(s) })
  })
})
