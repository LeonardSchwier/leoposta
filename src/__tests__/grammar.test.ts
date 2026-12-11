import { describe, it, expect } from 'vitest'
import { toHints, runGrammarCheck } from '../lib/grammar'
import { ApiError } from '../api'

describe('toHints', () => {
  it('quotes the flagged text and keeps message and suggestions', () => {
    expect(toHints('He go home', [{ offset: 3, length: 2, message: 'Use goes', replacements: ['goes'], rule: 'AGREE' }]))
      .toEqual([{ quote: 'go', message: 'Use goes', replacements: ['goes'] }])
  })
  it('shortens a long quote and folds line breaks', () => {
    const text = `a\n${'b'.repeat(200)}`
    const [h] = toHints(text, [{ offset: 0, length: text.length, message: 'm', replacements: [], rule: '' }])
    expect(h.quote.startsWith('a b')).toBe(true)
    expect(h.quote.length).toBe(81)
  })
})

describe('runGrammarCheck', () => {
  it('does not call the server for empty text', async () => {
    let calls = 0
    const r = await runGrammarCheck('  \n', 'en', async () => { calls++; return { matches: [] } })
    expect(r).toEqual({ ok: true, hints: [] })
    expect(calls).toBe(0)
  })
  it('passes text and language and maps the matches', async () => {
    const seen: string[] = []
    const r = await runGrammarCheck('He go', 'de', async (t, l) => { seen.push(t, l); return { matches: [{ offset: 3, length: 2, message: 'm', replacements: [], rule: '' }] } })
    expect(seen).toEqual(['He go', 'de'])
    expect(r).toEqual({ ok: true, hints: [{ quote: 'go', message: 'm', replacements: [] }] })
  })
  it('tells "not running" (503) apart from other failures', async () => {
    const down = await runGrammarCheck('x', 'en', async () => { throw new ApiError('No LanguageTool server is running on 127.0.0.1:8081', 503) })
    expect(down).toEqual({ ok: false, unreachable: true, message: 'No LanguageTool server is running on 127.0.0.1:8081' })
    const bad = await runGrammarCheck('x', 'en', async () => { throw new ApiError('bad', 502) })
    expect(bad).toMatchObject({ ok: false, unreachable: false })
    const net = await runGrammarCheck('x', 'en', async () => { throw new Error('offline') })
    expect(net).toMatchObject({ ok: false, unreachable: false, message: 'offline' })
  })
})
