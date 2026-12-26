import crypto from 'node:crypto'

const YEAR_S = 365 * 24 * 60 * 60
const hmac = (token, purpose) => crypto.createHmac('sha256', String(token)).update(purpose).digest('hex')

export function sessionCookie(token) {
  return { name: `leoposta_${hmac(token, 'cookie-name').slice(0, 12)}`, value: hmac(token, 'session') }
}

function same(given, expected) {
  const a = Buffer.from(String(given))
  const b = Buffer.from(String(expected))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function readCookie(req, name) {
  const pair = String(req.get('cookie') || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))
  return pair ? pair.slice(name.length + 1) : ''
}

const EVENT_STREAMS = new Set(['/idle', '/new-mail/stream'])
const isEventStream = (req) => req.method === 'GET' && EVENT_STREAMS.has(req.path)

function fromOwnPage(req) {
  const site = req.get('sec-fetch-site')
  return site ? site === 'same-origin' : isEventStream(req) || req.get('x-leoposta-client') === '1'
}

export function tokenMatcher(token) {
  const cookie = sessionCookie(token)
  return (req) => {
    const fromQuery = isEventStream(req) && typeof req.query.token === 'string' ? req.query.token : ''
    const given = req.get('x-leoposta-token') || fromQuery
    if (given) return same(given, token)
    return same(readCookie(req, cookie.name), cookie.value) && fromOwnPage(req)
  }
}

export function requireToken(token) {
  const matches = tokenMatcher(token)
  return (req, res, next) => {
    if (!matches(req)) return res.status(401).json({ error: 'unauthorized' })
    next()
  }
}

export function openSession(token) {
  const { name, value } = sessionCookie(token)
  return (req, res) => {
    res.cookie(name, value, {
      httpOnly: true, sameSite: 'strict', path: '/api', maxAge: YEAR_S * 1000,
      secure: String(req.get('origin') || '').startsWith('https://')
    })
    res.json({ ok: true })
  }
}
