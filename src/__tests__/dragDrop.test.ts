import { describe, it, expect } from 'vitest'
import { MESSAGE_DND_MIME, messageDragIds, encodeDragIds, decodeDragIds } from '../lib/dragDrop'

describe('messageDragIds', () => {
  it('carries the whole selection when the dragged row is part of it', () => {
    expect(messageDragIds(['1', '2', '3'], '2')).toEqual(['1', '2', '3'])
  })

  it('carries only the dragged row when it is not in the selection', () => {
    expect(messageDragIds(['1', '3'], '2')).toEqual(['2'])
  })

  it('falls back to the single row when nothing is selected', () => {
    expect(messageDragIds([], '7')).toEqual(['7'])
  })
})

describe('encode/decode drag payload', () => {
  it('round-trips an id list through the custom MIME type', () => {
    const encoded = encodeDragIds(['a', 'b'])
    const decoded = decodeDragIds((mime) => (mime === MESSAGE_DND_MIME ? encoded : ''))
    expect(decoded).toEqual(['a', 'b'])
  })

  it('falls back to text/plain', () => {
    const encoded = encodeDragIds(['x'])
    const decoded = decodeDragIds((mime) => (mime === 'text/plain' ? encoded : ''))
    expect(decoded).toEqual(['x'])
  })

  it('accepts a plain single id as text/plain', () => {
    expect(decodeDragIds((mime) => (mime === 'text/plain' ? '42' : ''))).toEqual(['42'])
  })

  it('returns null for empty or garbage payloads', () => {
    expect(decodeDragIds(() => '')).toBeNull()
    expect(decodeDragIds(() => '   ')).toBeNull()
    expect(decodeDragIds(() => '{"foo":1}')).toBeNull()
    expect(decodeDragIds(() => '[1, 2, "ok"]')).toEqual(['ok'])
    expect(decodeDragIds(() => '[]')).toBeNull()
  })
})
