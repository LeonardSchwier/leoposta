import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return r.status === 0 ? r.stdout.trim() : ''
}

export function buildInfo(cwd = ROOT) {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const top = git(cwd, ['rev-parse', '--show-toplevel'])
  const build = top && path.resolve(top) === path.resolve(cwd) ? git(cwd, ['rev-parse', '--short=7', 'HEAD']) : ''
  return { version, build }
}

export function applyBuildInfo(env = process.env, info = buildInfo()) {
  env.VITE_LEOPOSTA_VERSION = info.version
  env.VITE_LEOPOSTA_BUILD = info.build
  return env
}
