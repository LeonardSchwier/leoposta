export function newSendId(): string {
  const source = globalThis.crypto
  if (typeof source.randomUUID === 'function') return source.randomUUID()
  return Array.from(source.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
}

export const TRIED_AT_AN_UNKNOWN_TIME = '1970-01-01T00:00:00.000Z'

export type UnsureCode = 'send_unknown' | 'already_sent' | 'withdrawn'

export const isUnsure = (code: unknown): code is UnsureCode => code === 'send_unknown' || code === 'already_sent' || code === 'withdrawn'
