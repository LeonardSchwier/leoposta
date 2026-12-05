export function createAttemptLimiter({ max, windowMs, now = Date.now }) {
  let attempts = 0
  let windowStart = 0

  function expireIfDue() {
    if (attempts > 0 && now() - windowStart >= windowMs) attempts = 0
  }

  return {
    attempt() {
      expireIfDue()
      if (attempts >= max) return { ok: false, retryAfterMs: windowStart + windowMs - now() }
      if (attempts === 0) windowStart = now()
      attempts += 1
      return { ok: true }
    },
    reset() {
      attempts = 0
    }
  }
}
