import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SEALED = /^enc:v1:([0-9a-f]{8}):([A-Za-z0-9+/]+={0,2})$/
const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEYRING_TIMEOUT_MS = 5_000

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
  const store = ['application', 'leoposta', 'store', crypto.createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0, 16)]
  const found = new Map()
  let silent = false
  const call = (args, input) => {
    if (silent) return null
    const result = run('secret-tool', args, { input, encoding: 'utf8', timeout: KEYRING_TIMEOUT_MS })
    silent = result.status === null || (result.status !== 0 && !!String(result.stderr).trim())
    return silent ? null : result
  }
  const lookup = (attributes) => {
    const wanted = attributes.join(' ')
    if (!found.has(wanted)) {
      const result = call(['lookup', ...attributes])
      found.set(wanted, result?.status === 0 ? fromHex(result.stdout) : null)
    }
    return found.get(wanted)
  }
  const read = (id) => lookup([...store, 'key', id])
  const create = () => {
    const existing = lookup(store)
    if (existing || silent) return existing
    const key = crypto.randomBytes(32)
    const stored = call(['store', '--label=Leoposta password key', ...store, 'key', idOf(key)], key.toString('hex'))
    return stored?.status === 0 ? read(idOf(key)) : null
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
    if (!fs.existsSync(file)) publishNewKey(dataDir, file)
    const key = read()
    if (!key) throw new Error(`${file} does not hold a key; move it away and type the passwords again`)
    return key
  }
  return { name: 'file', read, create }
}

function publishNewKey(dataDir, file) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  fs.rmSync(temp, { force: true })
  try {
    const fd = fs.openSync(temp, 'wx', 0o600)
    try {
      fs.writeFileSync(fd, crypto.randomBytes(32).toString('hex'))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    linkWithoutReplacing(temp, file)
    syncDirectory(dataDir)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function linkWithoutReplacing(temp, file) {
  try {
    fs.linkSync(temp, file)
  } catch (err) {
    if (err.code === 'EEXIST') return
    fs.copyFileSync(temp, file, fs.constants.COPYFILE_EXCL)
  }
}

function syncDirectory(dir) {
  let fd
  try {
    fd = fs.openSync(dir, 'r')
    fs.fsyncSync(fd)
  } catch (err) {
    if (!['EINVAL', 'ENOTSUP', 'ENOSYS', 'EPERM', 'EISDIR'].includes(err.code)) throw err
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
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
      remember(source.read(id))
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
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES })
        decipher.setAAD(Buffer.from(context))
        decipher.setAuthTag(raw.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES))
        return Buffer.concat([decipher.update(raw.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
      } catch {
        return undefined
      }
    }
  }
}
