import { randomUUID } from 'node:crypto'
import { domainToASCII } from 'node:url'

const MINUTE = 60_000

export const RETRY_GIVE_UP_MS = 24 * 60 * MINUTE

export const MAX_SEND_ATTEMPTS = 30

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
  if (!err || typeof err !== 'object' || err.bodyStarted === false) return false
  if (Number.isInteger(Number(err.responseCode)) && Number(err.responseCode) >= 400) return false
  if (err.bodyStarted === true) return true
  if (classifySendError(err) !== 'transient') return false
  return !codesOf(err).some((code) => NOT_CONNECTED_CODES.has(code))
}

const NEVER_CONNECTED = /^(?:EDNS|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH):|: (?:connect|getaddrinfo) E/
const CONNECTION_LOST = /^(?:ECONNECTION|ESOCKET|ETIMEDOUT|ECONNRESET|EPIPE):/

export const mayHaveBeenSent = (lastError) => CONNECTION_LOST.test(lastError) && !NEVER_CONNECTED.test(lastError)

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

export function newMessageId(address, id = randomUUID()) {
  const at = typeof address === 'string' ? address.lastIndexOf('@') : -1
  const domain = at >= 0 ? domainToASCII(address.slice(at + 1)).toLowerCase() : ''
  const usable = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(domain)
  return `<${id}@${usable ? domain : 'localhost'}>`
}

export function afterFailedAttempt(msg, err, nowMs) {
  const attempts = (Number.isInteger(msg.attempts) && msg.attempts > 0 ? msg.attempts : 0) + 1
  const firstParsed = Date.parse(msg.firstAttemptAt)
  const firstAttemptMs = Number.isFinite(firstParsed) ? firstParsed : nowMs
  const base = { attempts, firstAttemptAt: new Date(firstAttemptMs).toISOString() }

  const transient = classifySendError(err) === 'transient'
  if (isAmbiguousFailure(err)) {
    return { status: 'unknown', ...base, lastError: describeSendError(err, '(not sent again: the server may already have received this mail)') }
  }
  const scheduledMs = Date.parse(msg.scheduled)
  if (transient && attempts < MAX_SEND_ATTEMPTS && Number.isFinite(scheduledMs)) {
    const next = nowMs + retryDelayMs(attempts)
    if (next <= Math.max(scheduledMs, firstAttemptMs) + RETRY_GIVE_UP_MS) {
      return { status: 'pending', ...base, lastError: describeSendError(err), nextAttemptAt: new Date(next).toISOString() }
    }
  }
  return { status: 'failed', ...base, lastError: describeSendError(err) }
}

export function rejectedOf(info) {
  const list = info && Array.isArray(info.rejected) ? info.rejected : []
  return list.map((r) => (typeof r === 'string' ? r : r && r.address)).filter(Boolean)
}
