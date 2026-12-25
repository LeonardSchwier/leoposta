import { spawn } from 'node:child_process'
import { after, cancel } from './timers.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TIMEOUT_MS = 3 * 60 * 1000
const LIST_CACHE_MS = 30 * 1000
let listCache = null

function keyringStamp() {
  const home = process.env.GNUPGHOME || path.join(os.homedir(), '.gnupg')
  return ['pubring.kbx', 'pubring.gpg', 'private-keys-v1.d']
    .map((f) => { try { return fs.statSync(path.join(home, f)).mtimeMs } catch { return 0 } })
    .join(':')
}

export function gnupgEnabledByEnv() {
  return process.env.LEOPOSTA_GNUPG !== 'off'
}

function run(args, { input, maxBytes = Infinity, timeoutMs = 20_000 } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('gpg', ['--batch', '--no-tty', '--yes', ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch {
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: 'gpg could not be started' })
      return
    }
    const out = []
    let size = 0
    let err = ''
    let tooBig = false
    const timer = after(timeoutMs, () => child.kill('SIGTERM'))
    child.stdout.on('data', (c) => {
      size += c.length
      if (size > maxBytes) { tooBig = true; child.kill('SIGTERM'); return }
      out.push(c)
    })
    child.stderr.on('data', (c) => { if (err.length < 64 * 1024) err += c.toString('utf8') })
    child.on('error', () => { cancel(timer); resolve({ code: -1, stdout: Buffer.alloc(0), stderr: 'gpg could not be started' }) })
    child.on('close', (code) => {
      cancel(timer)
      resolve({ code: tooBig ? -2 : code, stdout: Buffer.concat(out), stderr: err })
    })
    child.stdin.on('error', () => { })
    child.stdin.end(input ?? undefined)
  })
}

export async function secretKeys() {
  if (!gnupgEnabledByEnv()) return []
  const stamp = keyringStamp()
  if (listCache && listCache.stamp === stamp && Date.now() - listCache.at < LIST_CACHE_MS) return listCache.keys
  const r = await run(['--list-secret-keys', '--with-colons', '--fixed-list-mode'])
  const keys = []
  if (r.code === 0) {
    let cur = null
    let wantFpr = false
    for (const line of r.stdout.toString('utf8').split('\n')) {
      const f = line.split(':')
      if (f[0] === 'sec') { cur = { fingerprint: '', keyIds: [f[4].toUpperCase()], userIds: [] }; keys.push(cur); wantFpr = true }
      else if (f[0] === 'ssb' && cur) { cur.keyIds.push(f[4].toUpperCase()); wantFpr = false }
      else if (f[0] === 'fpr' && cur && wantFpr) { cur.fingerprint = f[9]; wantFpr = false }
      else if (f[0] === 'uid' && cur && f[9]) cur.userIds.push(f[9].replace(/\\x3a/g, ':'))
    }
  }
  listCache = { at: Date.now(), stamp, keys }
  return keys
}

export async function secretKeyFor(keyIds) {
  const wanted = keyIds.map((k) => k.toUpperCase())
  return (await secretKeys()).find((k) => k.keyIds.some((id) => wanted.includes(id))) || null
}

export function uidAddress(field) {
  const uid = field.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).trim()
  const open = uid.lastIndexOf('<')
  const address = open === -1 ? uid : uid.endsWith('>') ? uid.slice(open + 1, -1) : ''
  const clean = address.trim().toLowerCase()
  const at = clean.indexOf('@')
  const plain = at > 0 && at === clean.lastIndexOf('@') && at < clean.length - 1 && ![...clean].some((c) => c === '<' || c === '>' || c === ',' || c.trim() === '')
  return plain ? clean : ''
}

async function signerAddresses(fingerprints) {
  if (!fingerprints.length) return []
  const r = await run(['--list-keys', '--with-colons', '--fixed-list-mode', ...fingerprints])
  if (r.code !== 0) return []
  const addresses = r.stdout.toString('utf8').split('\n')
    .map((line) => line.split(':'))
    .filter((f) => f[0] === 'uid' && !['r', 'i', 'n'].includes(f[1]))
    .map((f) => uidAddress(f[9] || ''))
    .filter(Boolean)
  return [...new Set(addresses)]
}

export async function gnupgDecrypt(data, { maxBytes }) {
  const r = await run(['--status-fd', '2', '--decrypt'], { input: data, maxBytes, timeoutMs: TIMEOUT_MS })
  if (r.code === -1) return { ok: false, error: 'gpg_missing' }
  if (r.code === -2) return { ok: false, error: 'gpg_too_big' }
  const status = r.stderr.split('\n').filter((l) => l.startsWith('[GNUPG:] ')).map((l) => l.slice(9))
  if (!status.some((l) => l.startsWith('DECRYPTION_OKAY'))) return { ok: false, error: 'gpg_failed' }
  const plain = status.find((l) => l.startsWith('PLAINTEXT '))
  const filename = plain ? decodeURIComponent(plain.split(' ').slice(3).join(' ') || '') : ''
  let verified = null
  let signer = null
  let signed = false
  const validKeys = []
  for (const l of status) {
    const [kw, id, ...rest] = l.split(' ')
    if (kw === 'VALIDSIG') validKeys.push(rest.at(-1) || id)
    if (kw === 'GOODSIG') { signed = true; verified = true; signer = id }
    else if (kw === 'BADSIG') { signed = true; verified = false; signer = id }
    else if (kw === 'ERRSIG' && !signed) { signed = true; signer = id }
  }
  return { ok: true, data: r.stdout, filename, signed, verified, signer: signer ? signer.slice(-16).toLowerCase() : null, signerAddresses: verified === true ? await signerAddresses(validKeys) : [] }
}

export function forgetKeyList() { listCache = null }
