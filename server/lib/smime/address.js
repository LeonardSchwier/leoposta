import { domainToASCII } from 'node:url'

export function normalAddress(value) {
  const text = String(value ?? '').trim().toLowerCase()
  const at = text.lastIndexOf('@')
  if (at < 1 || text.length > 254 || /[\s\u0000-\u001f<>]/.test(text)) return null
  const domain = domainToASCII(text.slice(at + 1))
  return domain ? `${text.slice(0, at)}@${domain}` : null
}
