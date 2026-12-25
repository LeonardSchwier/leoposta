import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { SERVER_DIR, resolveDataDir } from './dataDir.js'

const read = (file) => {
  try { return fs.readFileSync(file, 'utf-8').trim() } catch { return '' }
}

export function loadToken({ env = process.env, serverDir = SERVER_DIR, dataDir = resolveDataDir({ env, serverDir }) } = {}) {
  if (env.LEOPOSTA_TOKEN) return env.LEOPOSTA_TOKEN
  const file = path.join(dataDir, 'api-token')
  const saved = read(path.join(serverDir, '.dev-token')) || read(file)
  if (saved) return saved
  const token = crypto.randomBytes(32).toString('hex')
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  try {
    fs.writeFileSync(file, token, { mode: 0o600, flag: 'wx' })
  } catch (e) {
    const other = e && e.code === 'EEXIST' ? read(file) : ''
    if (other) return other
    throw e
  }
  return token
}

export function allowedOrigins(env = process.env) {
  const port = env.PORT || '3001'
  return (env.ALLOWED_ORIGINS || `http://localhost:${port},http://127.0.0.1:${port}`)
    .split(',').map(s => s.trim()).filter(Boolean)
}

export function signInLink(token, origin) {
  return `${origin}/#token=${encodeURIComponent(token)}`
}
