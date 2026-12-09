import fs from 'node:fs'
import path from 'node:path'

const REV = /^[0-9a-f]{7,40}(?:-dirty)?$/

export function installedVersions(serverDir) {
  const none = { running: '', installed: '' }
  const parts = path.resolve(serverDir).split(path.sep)
  if (parts.length < 6) return none
  const [rev, lib, , backend, server] = parts.slice(-5)
  if (lib !== 'lib' || backend !== 'backend' || server !== 'server' || !REV.test(rev)) return none
  const root = parts.slice(0, -5).join(path.sep) || path.sep
  let target = ''
  try { target = fs.readlinkSync(path.join(root, 'current')) } catch { return { running: rev, installed: '' } }
  const installed = path.basename(target)
  return { running: rev, installed: REV.test(installed) && target === installed ? installed : '' }
}
