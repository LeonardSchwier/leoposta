import crypto from 'node:crypto'
import * as openpgp from 'openpgp'
import { fetchPublic } from './publicFetch.js'
import { mailDomain } from './autoconfig.js'

const ZBASE32 = 'ybndrfg8ejkmcpqxot1uwisza345h769'

export function zbase32(bytes) {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ZBASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return bits ? out + ZBASE32[(value << (5 - bits)) & 31] : out
}

export function wkdUrls(address) {
  const domain = mailDomain(address)
  if (!domain) return []
  const local = address.trim().slice(0, address.trim().indexOf('@'))
  const hash = zbase32(crypto.createHash('sha1').update(local.toLowerCase()).digest())
  const query = `?l=${encodeURIComponent(local)}`
  return [
    `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}${query}`,
    `https://${domain}/.well-known/openpgpkey/hu/${hash}${query}`
  ]
}

function sourcesFor(address, override) {
  if (override) return [{ name: 'key server', url: `${override.replace(/\/$/, '')}/by-email/${encodeURIComponent(address)}` }]
  return [
    ...wkdUrls(address).map((url, i) => ({ name: 'the mail domain', url, onlyWithoutSubdomain: i === 1 })),
    { name: 'keys.openpgp.org', url: `https://keys.openpgp.org/vks/v1/by-email/${encodeURIComponent(address)}` }
  ]
}

async function plainFetch(url, { deadline }) {
  const res = await fetch(url, { signal: deadline, redirect: 'error' })
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()).subarray(0, 200_000) }
}

async function keysIn(body) {
  return body.subarray(0, 40).toString('latin1').includes('-----BEGIN')
    ? openpgp.readKeys({ armoredKeys: body.toString('utf8') })
    : openpgp.readKeys({ binaryKeys: new Uint8Array(body) })
}

export async function keyFor(address, body) {
  const wanted = address.toLowerCase()
  for (const key of (await keysIn(body)).slice(0, 5)) {
    try { await key.getEncryptionKey() } catch { continue }
    const pub = key.toPublic()
    pub.users = pub.users.filter((u) => String(u.userID?.email || '').toLowerCase() === wanted)
    if (!pub.users.length) continue
    try {
      await pub.getEncryptionKey()
      await pub.getPrimaryUser()
    } catch { continue }
    return pub
  }
  return null
}

export const ADDRESS_DEADLINE_MS = 12_000

export async function findKeyOnline(address, { override = process.env.LEOPOSTA_KEY_LOOKUP_URL, fetcher } = {}) {
  if (!mailDomain(address)) return { key: null, unreachable: false }
  const get = fetcher || (override ? plainFetch : fetchPublic)
  const deadline = AbortSignal.timeout(ADDRESS_DEADLINE_MS)
  let failed = false
  let noSubdomain = false
  for (const source of sourcesFor(address, override)) {
    if (source.onlyWithoutSubdomain && !noSubdomain) continue
    try {
      const { status, body } = await get(source.url, { deadline })
      if (status === 200) {
        const key = await keyFor(address, body)
        if (key) return { key, source: source.name, unreachable: false }
      } else if (status !== 404) failed = true
    } catch (err) {
      if (err && err.code === 'ENOTFOUND') { noSubdomain = true; continue }
      failed = true
      console.warn(`[pgp] key lookup at ${source.name} failed:`, err && (err.code || err.message))
    }
  }
  return { key: null, unreachable: failed }
}
