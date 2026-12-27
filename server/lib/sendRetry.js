import { randomUUID } from 'node:crypto'
import { domainToASCII } from 'node:url'

const MINUTE = 60_000

export const RETRY_GIVE_UP_MS = 24 * 60 * MINUTE

export const MAX_SEND_ATTEMPTS = 30

export const MAX_AMBIGUOUS_ATTEMPTS = 3

const RETRY_DELAYS_MS = [1 * MINUTE, 5 * MINUTE, 15 * MINUTE]
const RETRY_DELAY_CAP_MS = 60 * MINUTE

const MAX_ERROR_TEXT = 300

const TRANSIENT_CODES = new Set([
  'ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'EDNS',
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE'
])

const NOT_CONNECTED_CODES = new Set(['EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'])

const TLS_SETUP_CODE = /^(CERT_|ERR_TLS_CERT_|ERR_SSL_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_)/

const codesOf = (err) => [err.code, err.originalCode].filter((c) => typeof c === 'string')

export function classifySendError(err) {
  if (!err || typeof err !== 'object') return 'permanent'
  const reply = Number(err.responseCode)
  if (Number.isInteger(reply)) {
    if (reply >= 400 && reply < 500) return 'transient'
    if (reply >= 500) return 'permanent'
  }
  const codes = codesOf(err)
  if (codes.some((code) => TLS_SETUP_CODE.test(code))) return 'permanent'
  return codes.some((code) => TRANSIENT_CODES.has(code)) ? 'transient' : 'permanent'
}

export function isAmbiguousFailure(err) {
  if (classifySendError(err) !== 'transient') return false
  const reply = Number(err.responseCode)
  if (Number.isInteger(reply) && reply >= 400 && reply < 500) return false
  return !codesOf(err).some((code) => NOT_CONNECTED_CODES.has(code))
}

export function retryDelayMs(failedAttempts) {
  const n = Number.isInteger(failedAttempts) && failedAttempts > 0 ? failedAttempts : 1
  return RETRY_DELAYS_MS[n - 1] ?? RETRY_DELAY_CAP_MS
}

export function describeSendError(err, note = '') {
  let text = ''
  if (typeof err === 'string') {
    text = err
  } else if (err && typeof err === 'object' && typeof err.message === 'string') {
    const code = typeof err.code === 'string' ? err.code : ''
    text = code ? `${code}: ${err.message}` : err.message
  }
  text = text.replace(/\s+/g, ' ').trim()
  if (!text) text = 'Unknown error'
  const tail = note ? ` ${note}` : ''
  const room = MAX_ERROR_TEXT - tail.length
  return (text.length > room ? `${text.slice(0, room - 1)}…` : text) + tail
}

export function newMessageId(address) {
  const at = typeof address === 'string' ? address.lastIndexOf('@') : -1
  const domain = at >= 0 ? domainToASCII(address.slice(at + 1)).toLowerCase() : ''
  const usable = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(domain)
  return `<${randomUUID()}@${usable ? domain : 'localhost'}>`
}

export function afterFailedAttempt(msg, err, nowMs) {
  const attempts = (Number.isInteger(msg.attempts) && msg.attempts > 0 ? msg.attempts : 0) + 1
  const firstParsed = Date.parse(msg.firstAttemptAt)
  const firstAttemptMs = Number.isFinite(firstParsed) ? firstParsed : nowMs
  const base = { attempts, firstAttemptAt: new Date(firstAttemptMs).toISOString() }

  const transient = classifySendError(err) === 'transient'
  const ambiguous = transient && isAmbiguousFailure(err)
  const cap = ambiguous ? MAX_AMBIGUOUS_ATTEMPTS : MAX_SEND_ATTEMPTS
  const scheduledMs = Date.parse(msg.scheduled)
  if (transient && attempts < cap && Number.isFinite(scheduledMs)) {
    const next = nowMs + retryDelayMs(attempts)
    if (next <= Math.max(scheduledMs, firstAttemptMs) + RETRY_GIVE_UP_MS) {
      return { status: 'pending', ...base, lastError: describeSendError(err), nextAttemptAt: new Date(next).toISOString() }
    }
  }
  const note = ambiguous ? '(giving up: the server may already have received this mail)' : ''
  return { status: 'failed', ...base, lastError: describeSendError(err, note) }
}

export function rejectedOf(info) {
  const list = info && Array.isArray(info.rejected) ? info.rejected : []
  return list.map((r) => (typeof r === 'string' ? r : r && r.address)).filter(Boolean)
}
