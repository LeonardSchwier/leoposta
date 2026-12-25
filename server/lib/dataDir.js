import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

export const SERVER_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const LEGACY_STATE_FILES = ['accounts.json', 'account.json', 'scheduled.json', 'rules.json', 'pgp_private.asc', 'pgp_publics.asc']

export function resolveDataDir({ env = process.env, serverDir = SERVER_DIR, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (env.LEOPOSTA_DATA_DIR) return path.resolve(env.LEOPOSTA_DATA_DIR)
  if (LEGACY_STATE_FILES.some(f => exists(path.join(serverDir, f)))) return serverDir
  const base = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share')
  return path.join(base, 'leoposta')
}
