import { domainToASCII } from 'node:url'

const MAX_ADDRESS = 254
const MAX_LABEL = 63
const LABEL = /^[a-z0-9-]+$/i
const WIDE_LABEL = /^[\p{L}\p{M}\p{N}-]+$/u
const LOCAL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i
const WIDE_LOCAL = /^[\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-]+$/u

const lowerAscii = (text) => text.replace(/[A-Z]/g, (c) => c.toLowerCase())
const isLabel = (label) => LABEL.test(label) && label.length <= MAX_LABEL && !label.startsWith('-') && !label.endsWith('-')

export const isHostname = (text) => text.split('.').every(isLabel)

function asciiLabel(label) {
  if (isLabel(label)) return lowerAscii(label)
  if (LABEL.test(label) || !WIDE_LABEL.test(label)) return null
  const converted = domainToASCII(label)
  return converted.startsWith('xn--') && isLabel(converted) ? converted : null
}

function split(value) {
  const parts = typeof value === 'string' && value.length <= MAX_ADDRESS ? value.split('@') : []
  return parts.length === 2 ? parts : null
}

export function normalAddress(value) {
  const parts = split(typeof value === 'string' ? value.trim() : value)
  if (!parts || !WIDE_LOCAL.test(parts[0])) return null
  const labels = parts[1].split('.').map(asciiLabel)
  return labels.includes(null) ? null : `${lowerAscii(parts[0])}@${labels.join('.')}`
}

export function certificateAddress(value) {
  const parts = split(value)
  return parts && LOCAL.test(parts[0]) && isHostname(parts[1]) ? lowerAscii(value) : null
}
