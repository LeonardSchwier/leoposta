import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SEALED = /^enc:v1:([0-9a-f]{8}):([A-Za-z0-9+/]+={0,2})$/
const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEYRING_TIMEOUT_MS = 10_000

export const isSealed = (value) => typeof value === 'string' && SEALED.test(value)

const idOf = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 8)
const fromHex = (text) => /^[0-9a-f]{64}$/.test(String(text).trim()) ? Buffer.from(String(text).trim(), 'hex') : null

function environmentSource(env) {
  const secret = env.LEOPOSTA_SECRET_KEY
  if (!secret) return null
  if (secret.length < 32) throw new Error('LEOPOSTA_SECRET_KEY must be at least 32 characters')
  const key = crypto.createHash('sha256').update(secret).digest()
  return { name: 'environment', read: () => key, create: () => key }
}

function keyringSource({ env, dataDir, run, platform }) {
  if (platform !== 'linux' || env.LEOPOSTA_KEYRING === 'off' || !env.DBUS_SESSION_BUS_ADDRESS) return null
  const entry = ['application', 'leoposta', 'store', crypto.createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0, 16)]
  const call = (args, input) => run('secret-tool', args, { input, encoding: 'utf8', timeout: KEYRING_TIMEOUT_MS })
  const read = () => {
    const found = call(['lookup', ...entry])
    return found.status === 0 ? fromHex(found.stdout) : null
  }
  const create = () => {
    const missing = call(['lookup', ...entry])
    if (missing.status !== 1 || String(missing.stderr).trim()) return read()
    call(['store', '--label=Leoposta password key', ...entry], crypto.randomBytes(32).toString('hex'))
    return read()
  }
  return { name: 'keyring', read, create }
}

function fileSource(dataDir) {
  const file = path.join(dataDir, 'secret.key')
  const read = () => {
    try {
      return fromHex(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
  }
  const create = () => {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    try {
      fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
    const key = read()
    if (!key) throw new Error(`${file} does not hold a key; move it away and type the passwords again`)
    return key
  }
  return { name: 'file', read, create }
}

export function createSecrets({ env = process.env, dataDir, run = spawnSync, platform = process.platform }) {
  const sources = [environmentSource(env), keyringSource({ env, dataDir, run, platform }), fileSource(dataDir)].filter(Boolean)
  const known = new Map()
  let sealingKey = null

  const remember = (key) => { if (key) known.set(idOf(key), key); return key }

  function keyToSeal() {
    for (const source of sources) {
      if (sealingKey) break
      sealingKey = remember(source.create())
    }
    return sealingKey
  }

  function keyById(id) {
    for (const source of sources) {
      if (known.has(id)) break
      remember(source.read())
    }
    return known.get(id)
  }

  return {
    seal(plain, context) {
      const key = keyToSeal()
      const nonce = crypto.randomBytes(NONCE_BYTES)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(context))
      const body = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
      return `enc:v1:${idOf(key)}:${Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64')}`
    },
    open(value, context) {
      const match = SEALED.exec(value)
      const key = match && keyById(match[1])
      if (!key) return undefined
      const raw = Buffer.from(match[2], 'base64')
      if (raw.length < NONCE_BYTES + TAG_BYTES) return undefined
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, NONCE_BYTES))
        decipher.setAAD(Buffer.from(context))
        decipher.setAuthTag(raw.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES))
        return Buffer.concat([decipher.update(raw.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
      } catch {
        return undefined
      }
    }
  }
}
