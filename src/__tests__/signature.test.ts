import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SIGNATURE,
  normalizeSignature,
  arrangeBody
} from '../lib/signature'

describe('normalizeSignature', () => {
  it('returns DEFAULT_SIGNATURE when null', () => {
    expect(normalizeSignature(null)).toEqual(DEFAULT_SIGNATURE)
  })

  it('returns DEFAULT_SIGNATURE when undefined', () => {
    expect(normalizeSignature(undefined)).toEqual(DEFAULT_SIGNATURE)
  })

  it('fills missing fields with defaults', () => {
    expect(normalizeSignature({ text: '— Leo' })).toEqual({
      enabled: false, text: '— Leo', position: 'standard'
    })
  })

  it('preserves all fields when given', () => {
    const sig = { enabled: true, text: '— Leo', position: 'after_quote' as const }
    expect(normalizeSignature(sig)).toEqual(sig)
  })
})

describe('arrangeBody', () => {
  it('leaves two free lines above the signature of a new mail', () => {
    expect(arrangeBody('— Leo', 'standard', '', '', '\n')).toBe('\n\n— Leo')
  })
  it('is empty without signature and quote', () => {
    expect(arrangeBody('', 'standard', '', '', '\n')).toBe('')
    expect(arrangeBody('', 'standard', 'Typed', '', '\n')).toBe('Typed')
  })
  it('reply: answer, signature, quote, each one empty line apart and no separator line', () => {
    expect(arrangeBody('— Leo', 'standard', 'Thanks!', 'On Monday, Erika wrote:\n> Hi', '\n'))
      .toBe('Thanks!\n\n— Leo\n\nOn Monday, Erika wrote:\n> Hi')
    expect(arrangeBody('', 'standard', '', 'On Monday, Erika wrote:\n> Hi', '\n'))
      .toBe('\n\nOn Monday, Erika wrote:\n> Hi')
  })
  it('puts the signature below the quote when asked', () => {
    expect(arrangeBody('— Leo', 'after_quote', '', 'Quote', '\n')).toBe('\n\nQuote\n\n— Leo')
  })
})
