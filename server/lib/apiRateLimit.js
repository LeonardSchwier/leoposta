import { Router } from 'express'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import { tokenMatcher } from './auth.js'

const STREAM_PATHS = new Set(['/idle', '/offline/status', '/new-mail/stream'])

export const DEFAULT_LIMITS = Object.freeze({ windowMs: 60_000, authLimit: 3000, badTokenLimit: 20 })

function limiter({ windowMs, limit, skip }) {
  return rateLimit({
    windowMs,
    limit,
    skip,
    keyGenerator: (req) => ipKeyGenerator(req.socket.remoteAddress || ''),
    standardHeaders: 'draft-8',
    legacyHeaders: true,
    handler: (req, res) => {
      const wait = Number(res.getHeader('Retry-After')) || Math.ceil(windowMs / 1000)
      res.status(429).json({ error: `Too many requests. Wait ${wait} seconds and try again.` })
    }
  })
}

export function apiRateLimit(token, limits = {}) {
  const { windowMs, authLimit, badTokenLimit } = { ...DEFAULT_LIMITS, ...limits }
  const valid = tokenMatcher(token)
  const router = Router()
  router.use(limiter({ windowMs, limit: badTokenLimit, skip: (req) => valid(req) }))
  router.use(limiter({
    windowMs,
    limit: authLimit,
    skip: (req) => !valid(req) || (req.method === 'GET' && STREAM_PATHS.has(req.path))
  }))
  return router
}
