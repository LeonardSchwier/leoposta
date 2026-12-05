import nodeFs from 'node:fs'
import path from 'node:path'

function writeAll(fs, fd, text) {
  const buf = Buffer.from(text, 'utf-8')
  let done = 0
  while (done < buf.length) {
    const n = fs.writeSync(fd, buf, done, buf.length - done)
    if (!(n > 0)) throw new Error('write made no progress')
    done += n
  }
}

export function resolveLink(file, fs = nodeFs) {
  let current = file
  for (let hops = 0; hops < 16; hops += 1) {
    let stat
    try { stat = fs.lstatSync(current) } catch { return current }
    if (!stat.isSymbolicLink()) return current
    current = path.resolve(path.dirname(current), fs.readlinkSync(current))
  }
  return file
}

const NO_REPLACE = new Set(['EBUSY', 'EXDEV', 'EACCES', 'EPERM', 'EROFS'])
const NO_FSYNC = new Set(['EINVAL', 'ENOTSUP', 'ENOSYS'])

export function writeFileAtomic(file, text, { mode = 0o600, fs = nodeFs } = {}) {
  const target = resolveLink(file, fs)
  const tmp = `${target}.${process.pid}.tmp`
  let fd
  try {
    try { fs.unlinkSync(tmp) } catch (err) { if (!err || err.code !== 'ENOENT') throw err }
    fd = fs.openSync(tmp, 'wx', mode)
    fs.fchmodSync(fd, mode)
    writeAll(fs, fd, text)
    try { fs.fsyncSync(fd) } catch (err) { if (!err || !NO_FSYNC.has(err.code)) throw err }
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmp, target)
  } catch (err) {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch { } }
    try { fs.unlinkSync(tmp) } catch { }
    if (err && NO_REPLACE.has(err.code)) {
      fs.writeFileSync(target, text, { mode })
      return
    }
    throw err
  }
  try {
    const dir = fs.openSync(path.dirname(target), 'r')
    try { fs.fsyncSync(dir) } finally { fs.closeSync(dir) }
  } catch { }
}

export function removeStaleTempFiles(dir, names, { fs = nodeFs, isAlive = pidIsAlive } = {}) {
  let entries
  try { entries = fs.readdirSync(dir) } catch { return 0 }
  let removed = 0
  for (const entry of entries) {
    const m = /^(.+)\.(\d+)\.tmp$/.exec(entry)
    if (!m || !names.includes(m[1])) continue
    if (isAlive(Number(m[2]))) continue
    try { fs.unlinkSync(path.join(dir, entry)); removed += 1 } catch { }
  }
  return removed
}

function pidIsAlive(pid) {
  if (pid === process.pid) return true
  try { process.kill(pid, 0); return true } catch (err) { return !!err && err.code === 'EPERM' }
}

const stamp = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

function asideName(fs, file) {
  const base = `${file}.corrupt-${stamp(new Date())}`
  let name = base
  for (let n = 2; fs.existsSync(name); n += 1) name = `${base}-${n}`
  return name
}

export function readJsonFile(file, { fallback, isValid = () => true, label = path.basename(file), log = console.error, onAside = () => {}, fs = nodeFs } = {}) {
  let text
  try {
    text = fs.readFileSync(file, 'utf-8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback
    throw err
  }
  let ok = false
  let value
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text)
    ok = isValid(value)
  } catch { ok = false }
  if (ok) return value
  const real = resolveLink(file, fs)
  const aside = asideName(fs, real)
  fs.renameSync(real, aside)
  log(`${label} is damaged (not valid JSON or not the expected shape) and was moved to ${aside}; starting without it.`)
  onAside({ label, aside })
  return fallback
}
