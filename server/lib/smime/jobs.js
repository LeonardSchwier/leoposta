import { Worker } from 'node:worker_threads'
import { after, cancel } from '../timers.js'
import { SmimeError } from './errors.js'

export const JOB_TIMEOUT_MS = 20_000
export const MAX_INPUT_BYTES = 48 * 1024 * 1024
const MAX_WAITING = 64
const LIMITS = { maxOldGenerationSizeMb: 512 }

export function createJobs({ timeoutMs = JOB_TIMEOUT_MS, start = () => new Worker(new URL('./worker.js', import.meta.url), { resourceLimits: LIMITS, env: {} }) } = {}) {
  const waiting = []
  let worker = null
  let current = null

  function settle(finish) {
    if (!current) return
    const { timer, ...job } = current
    cancel(timer)
    current = null
    worker?.unref()
    finish(job)
    next()
  }

  function drop(code) {
    const gone = worker
    worker = null
    gone?.removeAllListeners()
    gone?.on('error', () => {})
    void gone?.terminate()
    settle((job) => job.reject(new SmimeError(code)))
  }

  function ready() {
    if (worker) return worker
    worker = start()
    worker.on('message', ({ value, code }) => settle((job) => (code ? job.reject(new SmimeError(code)) : job.resolve(value))))
    worker.on('error', () => drop('smime_unreadable'))
    worker.on('exit', () => drop('smime_unreadable'))
    return worker
  }

  function next() {
    if (current || !waiting.length) return
    current = waiting.shift()
    current.timer = after(timeoutMs, () => drop('smime_timeout'))
    try {
      const running = ready()
      running.ref()
      running.postMessage({ name: current.name, data: current.data })
    } catch {
      drop('smime_unreadable')
    }
  }

  return function run(name, data) {
    if (Object.values(data).some((v) => v instanceof Uint8Array && v.length > MAX_INPUT_BYTES)) return Promise.reject(new SmimeError('smime_too_large'))
    if (waiting.length >= MAX_WAITING) return Promise.reject(new SmimeError('smime_busy'))
    return new Promise((resolve, reject) => {
      waiting.push({ name, data, resolve, reject })
      next()
    })
  }
}

export const runJob = createJobs()
