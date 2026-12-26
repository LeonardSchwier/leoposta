import dns from 'node:dns'
import https from 'node:https'
import net from 'node:net'

const HOST_NAME = /^[a-z0-9._-]+$/i

const blocked = new net.BlockList()
for (const [base, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(base, bits, 'ipv4')
const global6 = new net.BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
for (const [base, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) blocked.addSubnet(base, bits, 'ipv6')

export function isPublicAddress(address) {
  const family = net.isIP(address)
  if (family === 4) return !blocked.check(address, 'ipv4')
  if (family === 6) return global6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
  return false
}

export function publicLookup(resolve = dns.lookup) {
  return (hostname, options, callback) => resolve(hostname, { ...options, all: true }, (err, found) => {
    if (err) return callback(err)
    if (!found.length || found.some((a) => !isPublicAddress(a.address))) return callback(Object.assign(new Error(`${hostname} is not a public address`), { code: 'ENOTPUBLIC' }))
    if (options.all) return callback(null, found)
    callback(null, found[0].address, found[0].family)
  })
}

export function fetchPublic(url, { maxBytes = 200_000, timeoutMs = 8000, redirects = 2, deadline = AbortSignal.timeout(timeoutMs), method = 'GET', headers, body } = {}) {
  const target = new URL(url)
  const host = target.hostname
  if (!HOST_NAME.test(host) || target.protocol !== 'https:' || target.port || target.username || target.password || net.isIP(host)) {
    return Promise.reject(new Error('Only https addresses of public hosts are fetched'))
  }
  return new Promise((resolve, reject) => {
    const req = https.request({ protocol: 'https:', method, headers, host, path: target.pathname + target.search, lookup: publicLookup(), signal: deadline, agent: false }, (res) => {
      if (method === 'GET' && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume()
        resolve(Promise.resolve().then(() => fetchPublic(new URL(res.headers.location, target).href, { maxBytes, redirects: redirects - 1, deadline })))
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        resolve({ status: res.statusCode, body: Buffer.alloc(0) })
        return
      }
      const chunks = []
      let size = 0
      res.on('data', (c) => {
        size += c.length
        if (size > maxBytes) req.destroy(new Error('The answer is too large'))
        else chunks.push(c)
      })
      res.on('end', () => resolve({ status: 200, body: Buffer.concat(chunks) }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(body)
  })
}
