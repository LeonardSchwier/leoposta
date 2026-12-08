import { describe, it, expect } from 'vitest'
import { batchNote, undoNote } from '../lib/undo'

describe('batchNote: one toast for a batch of actions', () => {
  it('nothing to say is empty', () => {
    expect(batchNote([])).toBe('')
  })
  it('one action keeps its own words', () => {
    expect(batchNote(['Moved to Trash'])).toBe('Moved to Trash')
  })
  it('the same result for many messages names the count', () => {
    expect(batchNote(['Moved to Trash', 'Moved to Trash', 'Moved to Trash'])).toBe('Moved to Trash (3 messages)')
  })
  it('different results are each said once', () => {
    expect(batchNote(['Moved to Trash', 'That message no longer exists on the server', 'Moved to Trash']))
      .toBe('Moved to Trash · That message no longer exists on the server')
  })
})

describe('undoNote', () => {
  it('says what came back', () => {
    expect(undoNote(1, [])).toBe('Restored')
    expect(undoNote(3, [])).toBe('3 messages restored')
  })
  it('names the first reason when some or all could not come back', () => {
    expect(undoNote(1, ['Over quota'])).toBe('Could not undo: Over quota')
    expect(undoNote(3, ['Over quota'])).toBe('Could not undo 1 of 3: Over quota')
    expect(undoNote(2, ['A', 'B'])).toBe('Could not undo: A')
  })
})
