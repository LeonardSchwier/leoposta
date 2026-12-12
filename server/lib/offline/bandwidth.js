import { pause as realPause } from '../timers.js'

export function ceilingFromEnv(env = process.env) {
  const kbps = Number(env.LEOPOSTA_OFFLINE_MAX_KBPS)
  return Number.isFinite(kbps) && kbps > 0 ? Math.floor(kbps * 1024) : 0
}

export function createPacer({ bytesPerSecond = ceilingFromEnv(), pause = realPause, now = () => Date.now() } = {}) {
  if (!bytesPerSecond) return async () => {}
  let readyAt = 0
  return async (bytes, startedAt = now()) => {
    const start = Math.max(startedAt, readyAt)
    readyAt = start + (bytes / bytesPerSecond) * 1000
    const wait = readyAt - now()
    if (wait > 0) await pause(wait)
  }
}
