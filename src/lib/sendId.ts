export function newSendId(): string {
  const source = globalThis.crypto
  if (typeof source.randomUUID === 'function') return source.randomUUID()
  return Array.from(source.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
}

export type UnsureCode = 'send_unknown' | 'already_sent'

export const isUnsure = (code: unknown): code is UnsureCode => code === 'send_unknown' || code === 'already_sent'
