const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])

export function hostnameOf(value) {
  const v = String(value || '').trim().toLowerCase()
  if (v.startsWith('[')) {
    const end = v.indexOf(']')
    return end === -1 ? '' : v.slice(1, end)
  }
  const colon = v.indexOf(':')
  return colon === -1 ? v : v.slice(0, colon)
}

export function configuredHosts(allowedOrigins = [], allowedHostsEnv = '') {
  const out = new Set()
  for (const o of allowedOrigins) {
    try { out.add(new URL(o).hostname.replace(/^\[|\]$/g, '').toLowerCase()) } catch {}
  }
  for (const h of String(allowedHostsEnv || '').split(',')) {
    const name = hostnameOf(h)
    if (name) out.add(name)
  }
  return out
}

export function isAllowedHost(hostHeader, extraHosts) {
  const name = hostnameOf(hostHeader)
  if (!name) return false
  return LOOPBACK.has(name) || name.endsWith('.localhost') || extraHosts.has(name)
}

export function requireAllowedHost({ allowedOrigins = [], allowedHostsEnv = '' } = {}) {
  const extra = configuredHosts(allowedOrigins, allowedHostsEnv)
  return (req, res, next) => {
    if (req.headers.host === undefined) return next()
    if (isAllowedHost(req.headers.host, extra)) return next()
    res.status(403).json({ error: 'host_not_allowed' })
  }
}
