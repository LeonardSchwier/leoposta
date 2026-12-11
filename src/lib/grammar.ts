import { MailAPI, ApiError } from '../api'

export interface GrammarMatch {
  offset: number
  length: number
  message: string
  replacements: string[]
  rule: string
}

export interface GrammarHint {
  quote: string
  message: string
  replacements: string[]
}

export type GrammarResult =
  | { ok: true, hints: GrammarHint[] }
  | { ok: false, unreachable: boolean, message: string }

const MAX_QUOTE = 80

export function toHints(text: string, matches: GrammarMatch[]): GrammarHint[] {
  return matches.map((m) => {
    const raw = text.slice(m.offset, m.offset + m.length).replace(/\s+/g, ' ').trim()
    const quote = raw.length > MAX_QUOTE ? `${raw.slice(0, MAX_QUOTE)}…` : raw
    return { quote, message: m.message, replacements: m.replacements }
  })
}

export async function runGrammarCheck(
  text: string,
  lang: 'auto' | 'de' | 'en',
  check: (text: string, lang: 'auto' | 'de' | 'en') => Promise<{ matches: GrammarMatch[] }> = (t, l) => MailAPI.checkGrammar(t, l),
): Promise<GrammarResult> {
  if (!text.trim()) return { ok: true, hints: [] }
  try {
    const { matches } = await check(text, lang)
    return { ok: true, hints: toHints(text, matches) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, unreachable: err instanceof ApiError && err.status === 503, message }
  }
}
