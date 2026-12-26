import * as openpgp from 'openpgp'
import { fetchPublic } from './publicFetch.js'
import { wkdUrls } from './keyLookup.js'
import { PgpKeyError } from './pgp.js'

const VKS = 'https://keys.openpgp.org/vks/v1'
const MAX_ANSWER_BYTES = 200_000
const DEADLINE_MS = 20_000
const TOKEN = /^[\x21-\x7e]{1,4000}$/
const STATES = new Set(['unpublished', 'pending', 'published', 'revoked'])

export function addressesOf(key) {
  return [...new Set(key.users.map((u) => String(u.userID?.email || '').toLowerCase()).filter(Boolean))]
}

async function testStackPost(url, { method, headers, body, deadline }) {
  const res = await fetch(url, { method, headers, body, signal: deadline, redirect: 'error' })
  const answer = Buffer.from(await res.arrayBuffer())
  if (answer.length > MAX_ANSWER_BYTES) throw new Error('The answer is too large')
  return { status: res.status, body: answer }
}

const failed = () => new PgpKeyError('keys.openpgp.org did not accept the request. Try again later.', 502)

async function ask(path, data, { override = process.env.LEOPOSTA_KEY_LOOKUP_URL, fetcher } = {}) {
  const base = override ? override.replace(/\/$/, '') : VKS
  const send = fetcher || (override ? testStackPost : fetchPublic)
  try {
    const { status, body } = await send(`${base}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      redirects: 0,
      maxBytes: MAX_ANSWER_BYTES,
      deadline: AbortSignal.timeout(DEADLINE_MS)
    })
    if (status !== 200) throw new Error(`status ${status}`)
    return JSON.parse(body.toString('utf8'))
  } catch (err) {
    console.warn(`[pgp] keys.openpgp.org ${path} failed:`, err && (err.code || err.name))
    throw failed()
  }
}

function statesOf(key, answer) {
  if (String(answer?.key_fpr || '').toUpperCase() !== key.getFingerprint().toUpperCase()) throw failed()
  const own = new Set(addressesOf(key))
  return Object.fromEntries(Object.entries(answer.status || {})
    .map(([address, state]) => [address.toLowerCase(), state])
    .filter(([address, state]) => own.has(address) && STATES.has(state)))
}

export async function uploadPublicKey(key, options) {
  const answer = await ask('upload', { keytext: key.toPublic().armor() }, options)
  const status = statesOf(key, answer)
  if (typeof answer.token !== 'string' || !TOKEN.test(answer.token)) throw failed()
  return { token: answer.token, status }
}

export async function requestVerification(key, { token, addresses }, options) {
  const own = new Set(addressesOf(key))
  if (typeof token !== 'string' || !TOKEN.test(token)) throw new PgpKeyError('Upload the key again first')
  if (!Array.isArray(addresses) || !addresses.length || addresses.length > 20 || !addresses.every((a) => typeof a === 'string' && own.has(a))) {
    throw new PgpKeyError('Choose an address of this key')
  }
  return { status: statesOf(key, await ask('request-verify', { token, addresses }, options)) }
}

const bare = (url) => url.split('?')[0]
const policyUrl = (url) => url.replace(/\/hu\/[^/]+$/, '/policy')

export function wkdEntries(key) {
  return addressesOf(key).flatMap((address) => {
    const [advanced, direct] = wkdUrls(address).map(bare)
    if (!advanced) return []
    return [{ address, name: advanced.slice(advanced.lastIndexOf('/') + 1), advanced, direct, advancedPolicy: policyUrl(advanced), directPolicy: policyUrl(direct) }]
  })
}

export async function wkdKeyFile(key, address) {
  const entry = wkdEntries(key).find((e) => e.address === address)
  if (!entry) throw new PgpKeyError('This key has no such address', 404)
  const pub = await openpgp.readKey({ armoredKey: key.toPublic().armor() })
  pub.users = pub.users.filter((u) => String(u.userID?.email || '').toLowerCase() === address)
  return { name: entry.name, data: Buffer.from(pub.write()) }
}
