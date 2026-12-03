// GnuPG on this computer, as a second place for the owner's private keys.
//
// Only with the owner's consent (the `useGnupg` setting: true / false / not
// asked yet), and only for mail that none of Leoposta's own keys can open:
// then `gpg --decrypt` does the work. The private key never leaves GnuPG;
// its passphrase is asked by GnuPG's own dialog (pinentry via gpg-agent),
// never by Leoposta. Listing keys reads key IDs and user IDs, nothing secret.
//
// LEOPOSTA_GNUPG=off turns it off (the test suites set it, so a developer's
// own keyring is never read); GNUPGHOME is honoured like gpg does.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TIMEOUT_MS = 3 * 60 * 1000 // the owner may be typing a passphrase into pinentry
const LIST_CACHE_MS = 30 * 1000
let listCache = null

/** Changes when keys are added or removed in GnuPG: the key list is listed
 * again then, not after the cache time (a key just created is seen at once). */
function keyringStamp() {
  const home = process.env.GNUPGHOME || path.join(os.homedir(), '.gnupg')
  return ['pubring.kbx', 'pubring.gpg', 'private-keys-v1.d']
    .map((f) => { try { return fs.statSync(path.join(home, f)).mtimeMs } catch { return 0 } })
    .join(':')
}

export function gnupgEnabledByEnv() {
  return process.env.LEOPOSTA_GNUPG !== 'off'
}

/** Run gpg; resolves { code, stdout: Buffer, stderr: string }. Never throws
 * for a missing gpg (code -1). `input` goes to stdin. */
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
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
    child.stdout.on('data', (c) => {
      size += c.length
      if (size > maxBytes) { tooBig = true; child.kill('SIGTERM'); return }
      out.push(c)
    })
    child.stderr.on('data', (c) => { if (err.length < 64 * 1024) err += c.toString('utf8') })
    child.on('error', () => { clearTimeout(timer); resolve({ code: -1, stdout: Buffer.alloc(0), stderr: 'gpg could not be started' }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: tooBig ? -2 : code, stdout: Buffer.concat(out), stderr: err })
    })
    child.stdin.on('error', () => { /* gpg exited before reading all of it */ })
    child.stdin.end(input ?? undefined)
  })
}

/**
 * GnuPG's secret keys: [{ fingerprint, keyIds (key and subkeys, upper-case
 * hex), userIds }]. [] when GnuPG is off, missing or has none.
 */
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

/** The GnuPG secret key that holds one of `keyIds` (upper-case hex), or null. */
export async function secretKeyFor(keyIds) {
  const wanted = keyIds.map((k) => k.toUpperCase())
  return (await secretKeys()).find((k) => k.keyIds.some((id) => wanted.includes(id))) || null
}

/**
 * Decrypt `data` (armored text or binary OpenPGP) with gpg. Resolves
 *   { ok: true, data: Buffer, filename, signed, verified, signer }
 *   { ok: false, error }  error: 'gpg_failed' (wrong key, cancelled passphrase
 *     dialog, damaged data), 'gpg_too_big', 'gpg_missing'
 * verified: true (good signature), false (bad), null (unknown signer key).
 */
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
  for (const l of status) {
    const [kw, id] = l.split(' ')
    if (kw === 'GOODSIG') { signed = true; verified = true; signer = id }
    else if (kw === 'BADSIG') { signed = true; verified = false; signer = id }
    else if (kw === 'ERRSIG' && !signed) { signed = true; signer = id }
  }
  return { ok: true, data: r.stdout, filename, signed, verified, signer: signer ? signer.slice(-16).toLowerCase() : null }
}

/** For tests: forget the cached key list. */
export function forgetKeyList() { listCache = null }
