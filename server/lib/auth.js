import crypto from 'node:crypto'

export function requireToken(token) {
  const expected = Buffer.from(String(token))
  return (req, res, next) => {
    const queryOk = req.method === 'GET' && req.path === '/idle'
    const fromQuery = queryOk && typeof req.query.token === 'string' ? req.query.token : ''
    const given = Buffer.from(String(req.get('x-leoposta-token') || fromQuery))
    const ok = given.length === expected.length && crypto.timingSafeEqual(given, expected)
    if (!ok) return res.status(401).json({ error: 'unauthorized' })
    next()
  }
}
