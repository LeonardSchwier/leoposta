import crypto from 'node:crypto'
import vm from 'node:vm'

export const REGEX_BUDGET_MS = 25
export const REGEX_RETRY_MS = 100
export const MAX_PATTERN_LENGTH = 256
export const MAX_INPUT_LENGTH = 100_000
export const SLOW_MEMO_TTL_MS = 5 * 60_000
export const WINDOW_MS = 2_000
export const WINDOW_BUDGET_MS = 250
const CHARGE_ABOVE_MS = 1
const MAX_REMEMBERED = 500

const context = vm.createContext({ re: null, text: '' })
const script = new vm.Script('re.test(text)')
const compiled = new Map()
const slow = new Map()
let clock = Date.now
let windowStart = -Infinity
let spent = 0
let warnedThisWindow = false
const inSandbox = (ms) => script.runInContext(context, { timeout: ms })
let run = inSandbox

const timedOut = (err) => !!err && err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'

function runTwice() {
  try {
    return run(REGEX_BUDGET_MS)
  } catch (err) {
    if (!timedOut(err)) throw err
    return run(REGEX_RETRY_MS)
  }
}

function compile(pattern) {
  if (compiled.has(pattern)) return compiled.get(pattern)
  let re = null
  if (pattern.length <= MAX_PATTERN_LENGTH) {
    try { re = new RegExp(pattern, 'i') } catch { re = null }
  }
  if (compiled.size >= MAX_REMEMBERED) compiled.clear()
  compiled.set(pattern, re)
  return re
}

const slowKey = (pattern, text) =>
  `${pattern}\u0000${crypto.createHash('sha1').update(text).digest('base64')}`

export function safeRegexTest(pattern, text) {
  if (typeof pattern !== 'string') return false
  const re = compile(pattern)
  if (!re) return false
  const input = text == null ? '' : String(text).slice(0, MAX_INPUT_LENGTH)

  const now = clock()
  if (now - windowStart >= WINDOW_MS) {
    windowStart = now
    spent = 0
    warnedThisWindow = false
  }
  if (spent >= WINDOW_BUDGET_MS) {
    if (!warnedThisWindow) {
      warnedThisWindow = true
      console.warn(`[rules] regex conditions used ${WINDOW_BUDGET_MS} ms of CPU in ${WINDOW_MS / 1000} s; skipping the rest of that window`)
    }
    return false
  }
  let key = null
  if (slow.size > 0) {
    key = slowKey(pattern, input)
    const until = slow.get(key)
    if (until !== undefined) {
      if (until > now) return false
      slow.delete(key)
    }
  }

  context.re = re
  context.text = input
  const started = performance.now()
  try {
    return runTwice() === true
  } catch (err) {
    if (timedOut(err)) {
      if (slow.size >= MAX_REMEMBERED) slow.clear()
      slow.set(key ?? slowKey(pattern, input), now + SLOW_MEMO_TTL_MS)
      console.warn(`[rules] regex ${JSON.stringify(pattern.slice(0, 60))} exceeded ${REGEX_BUDGET_MS} ms on one message; that message is skipped for it for ${SLOW_MEMO_TTL_MS / 60_000} minutes`)
    }
    return false
  } finally {
    context.re = null
    context.text = ''
    const elapsed = performance.now() - started
    if (elapsed > CHARGE_ABOVE_MS) spent += elapsed
  }
}

export function isValidPattern(pattern) {
  return typeof pattern === 'string' && compile(pattern) !== null
}

export function resetSafeRegexForTests({ now, runner } = {}) {
  compiled.clear()
  slow.clear()
  clock = now || Date.now
  run = runner ? (ms) => runner(() => inSandbox(ms), ms) : inSandbox
  windowStart = -Infinity
  spent = 0
  warnedThisWindow = false
}
