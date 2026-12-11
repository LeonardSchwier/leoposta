import crypto from 'node:crypto'

export function tokenMatcher(token) {
  const expected = Buffer.from(String(token))
  return (req) => {
    const queryOk = req.method === 'GET' && req.path === '/idle'
    const fromQuery = queryOk && typeof req.query.token === 'string' ? req.query.token : ''
    const given = Buffer.from(String(req.get('x-leoposta-token') || fromQuery))
    return given.length === expected.length && crypto.timingSafeEqual(given, expected)
  }
}

export function requireToken(token) {
  const matches = tokenMatcher(token)
  return (req, res, next) => {
    if (!matches(req)) return res.status(401).json({ error: 'unauthorized' })
    next()
  }
}
