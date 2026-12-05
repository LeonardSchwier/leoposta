import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = path.resolve(__dirname, '..')
export const DEV_TOKEN_FILE = path.join(ROOT_DIR, 'server', '.dev-token')

export function resolveDevToken({ persist = false } = {}) {
  if (process.env.LEOPOSTA_TOKEN && process.env.LEOPOSTA_TOKEN.length) {
    return process.env.LEOPOSTA_TOKEN
  }
  if (fs.existsSync(DEV_TOKEN_FILE)) {
    const v = fs.readFileSync(DEV_TOKEN_FILE, 'utf-8').trim()
    if (v.length) return v
  }
  if (!persist) return null
  const token = crypto.randomBytes(32).toString('hex')
  try {
    fs.mkdirSync(path.dirname(DEV_TOKEN_FILE), { recursive: true })
    fs.writeFileSync(DEV_TOKEN_FILE, token, { mode: 0o600, flag: 'wx' })
    return token
  } catch (e) {
    if (e && e.code === 'EEXIST') {
      const existing = fs.readFileSync(DEV_TOKEN_FILE, 'utf-8').trim()
      if (existing.length) return existing
    }
    return token
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  resolveDevToken({ persist: true })
}
