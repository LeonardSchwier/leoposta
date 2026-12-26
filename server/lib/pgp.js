import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import * as openpgp from 'openpgp'
import { simpleParser } from 'mailparser'
import { DATA_DIR, state, getSetting } from './state.js'
import { secretKeyFor, gnupgDecrypt } from './gnupg.js'
import { isEncryptedFile, listAttachments, parseMessageSource } from './attachments.js'
import { armorLine, armoredBlock, armoredBlocks, PRIVATE_KEY_BLOCK } from './armor.js'
import { writeFileAtomic, removeStaleTempFiles } from './jsonFile.js'

export const PGP_KEY_DIR = path.join(DATA_DIR, 'pgp-keys')
export const LEGACY_PRIVATE_FILE = path.join(DATA_DIR, 'pgp_private.asc')
const PGP_PUBLIC_FILE = path.join(DATA_DIR, 'pgp_publics.asc')
const KEY_TTL_MS = 15 * 60 * 1000
export const MAX_DECRYPTED_BYTES = 32 * 1024 * 1024
const MAX_PGP_NESTING = 5
const unlocked = new Map()

if (fs.existsSync(path.join(DATA_DIR, 'pgp_passphrase.txt'))) {
  console.warn('pgp_passphrase.txt is no longer used; delete it')
}

export function accountFileId(acct) {
  const id = String((acct && (acct.id || acct.email)) || '')
  return /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/.test(id)
    ? id
    : crypto.createHash('sha256').update(id).digest('hex')
}

export function keyFileFor(acct) {
  return path.join(PGP_KEY_DIR, `${accountFileId(acct)}.asc`)
}

removeStaleTempFiles(DATA_DIR, ['pgp_publics.asc', 'pgp_private.asc'])
try {
  const keyTemps = fs.readdirSync(PGP_KEY_DIR)
    .map((n) => /^(.+\.asc)\.\d+\.tmp$/.exec(n))
    .filter(Boolean)
    .map((m) => m[1])
  if (keyTemps.length) removeStaleTempFiles(PGP_KEY_DIR, keyTemps)
} catch { }

function writePrivate(file, armored) {
  fs.mkdirSync(PGP_KEY_DIR, { recursive: true, mode: 0o700 })
  writeFileAtomic(file, armored, { mode: 0o600 })
}

export function migrateLegacyKey(accounts = state.accounts) {
  if (!accounts.length || !fs.existsSync(LEGACY_PRIVATE_FILE)) return 0
  try {
    const armored = fs.readFileSync(LEGACY_PRIVATE_FILE, 'utf-8')
    let copied = 0
    for (const a of accounts) {
      const f = keyFileFor(a)
      if (fs.existsSync(f)) continue
      writePrivate(f, armored)
      if (fs.readFileSync(f, 'utf-8') !== armored) throw new Error(`could not write ${f}`)
      copied++
    }
    fs.unlinkSync(LEGACY_PRIVATE_FILE)
    console.log(`[pgp] moved the PGP private key to ${copied} account(s): ${accounts.map(a => a.email).join(', ')}`)
    return copied
  } catch (err) {
    console.error('[pgp] could not move the PGP private key to the accounts:', err && err.message)
    return 0
  }
}

async function readPrivateKeysIn(text) {
  const blocks = armoredBlocks(String(text), PRIVATE_KEY_BLOCK)
  if (!blocks.length) throw new Error(`no ${armorLine('BEGIN', PRIVATE_KEY_BLOCK)} found`)
  const byFp = new Map()
  for (const b of blocks) {
    for (const k of await openpgp.readPrivateKeys({ armoredKeys: b })) {
      if (!byFp.has(k.getFingerprint())) byFp.set(k.getFingerprint(), k)
    }
  }
  return [...byFp.values()]
}

async function readOwnKeys(acct) {
  migrateLegacyKey()
  if (!acct) return []
  const f = keyFileFor(acct)
  if (!fs.existsSync(f)) return []
  return readPrivateKeysIn(fs.readFileSync(f, 'utf-8'))
}

async function readOwnKey(acct) {
  return (await readOwnKeys(acct))[0] || null
}

function writeOwnKeys(acct, keys) {
  if (!keys.length) { try { fs.unlinkSync(keyFileFor(acct)) } catch {} ; return }
  writePrivate(keyFileFor(acct), keys.map((k) => k.armor().trim()).join('\n\n') + '\n')
}

export function hasOwnKey(acct) {
  migrateLegacyKey()
  return !!acct && fs.existsSync(keyFileFor(acct))
}

function unlockedFor(privateKey) {
  if (!privateKey) return null
  const fp = privateKey.getFingerprint()
  const u = unlocked.get(fp)
  if (!u) return null
  if (Date.now() > u.expiresAt) { unlocked.delete(fp); return null }
  u.expiresAt = Date.now() + KEY_TTL_MS
  return u.key
}

function remember(key) {
  unlocked.set(key.getFingerprint(), { key, expiresAt: Date.now() + KEY_TTL_MS })
}

const usable = (k) => (k.isDecrypted() ? k : unlockedFor(k))

export async function usableOwnKey(acct) {
  const k = await readOwnKey(acct)
  if (!k) return { key: null, locked: false, own: null }
  const u = usable(k)
  return { key: u, locked: !u, own: k }
}

const keyIdsOf = (k) => [k, ...k.subkeys].map((s) => s.getKeyID().toHex())

async function decryptionKeysFor(acct, message) {
  const own = await readOwnKeys(acct)
  if (!own.length) return { error: 'pgp_no_key' }
  const wanted = message.getEncryptionKeyIDs().map((id) => id.toHex())
  const wildcard = wanted.length === 0 || wanted.includes('0000000000000000')
  const matching = wildcard ? own : own.filter((k) => keyIdsOf(k).some((id) => wanted.includes(id)))
  if (!matching.length) return { error: 'pgp_wrong_key', keyIds: wanted.map((id) => id.toUpperCase()) }
  const keys = matching.map(usable).filter(Boolean)
  return keys.length ? { keys } : { error: 'pgp_locked' }
}

async function gnupgFallback(found, message) {
  if (found.error !== 'pgp_wrong_key' && found.error !== 'pgp_no_key') return null
  const keyIds = message.getEncryptionKeyIDs().map((id) => id.toHex().toUpperCase())
  const decision = getSetting('useGnupg')
  if (decision === false) return null
  const key = await secretKeyFor(keyIds).catch(() => null)
  if (!key) return null
  if (decision === true) return { use: true }
  return { error: 'pgp_gnupg_available', keyIds, gnupgKey: key.fingerprint }
}

async function allUsableOwnKeys(acct) {
  return (await readOwnKeys(acct)).map(usable).filter(Boolean)
}

export async function pgpLock(acct) {
  if (acct === undefined) { unlocked.clear(); return }
  for (const k of await readOwnKeys(acct).catch(() => [])) unlocked.delete(k.getFingerprint())
}

function userIdsOf(key) {
  return key.users.map(u => u.userID).filter(Boolean).map(u => ({ name: u.name || '', email: (u.email || '').toLowerCase() }))
}

export async function pgpState(acct) {
  let keys = []
  try { keys = await readOwnKeys(acct) } catch {}
  const k = keys[0] || null
  return {
    account: (acct && acct.email) || null,
    hasPrivateKey: !!k,
    hasPublicKey: (await readPublicKeys()).length > 0,
    hasPassphrase: !!k && !k.isDecrypted(),
    unlocked: !!k && !k.isDecrypted() && !!unlockedFor(k),
    fingerprint: k ? k.getFingerprint().toUpperCase() : null,
    userIds: k ? userIdsOf(k) : [],
    keys: keys.map((key, i) => ({
      fingerprint: key.getFingerprint().toUpperCase(),
      keyIds: keyIdsOf(key).map((id) => id.toUpperCase()),
      userIds: userIdsOf(key),
      hasPassphrase: !key.isDecrypted(),
      unlocked: !key.isDecrypted() && !!unlockedFor(key),
      isDefault: i === 0
    }))
  }
}

export class BadPassphraseError extends Error {
  constructor() { super('Wrong passphrase for this private key'); this.code = 'bad_passphrase' }
}

async function decryptWithPassphrase(privateKey, passphrase) {
  try {
    return await openpgp.decryptKey({ privateKey, passphrase })
  } catch {
    throw new BadPassphraseError()
  }
}

export async function savePgp(acct, { privateAsc, publicAsc, passphrase }) {
  let keys = null
  const unlockedKeys = []
  if (privateAsc) {
    if (!acct) throw new Error('No account configured: add an account before its PGP key')
    try {
      keys = await readPrivateKeysIn(privateAsc)
    } catch (e) {
      throw new Error(`Not a valid OpenPGP private key (${e.message})`)
    }
    const prot = keys.filter((k) => !k.isDecrypted())
    if (prot.length && typeof passphrase === 'string' && passphrase.length) {
      for (const k of prot) {
        try { unlockedKeys.push(await decryptWithPassphrase(k, passphrase)) } catch { }
      }
      if (!unlockedKeys.length) throw new BadPassphraseError()
    }
  }
  let pubs = null
  if (publicAsc) {
    try {
      pubs = await readArmoredKeys(publicAsc)
    } catch (e) {
      throw new Error(`Not a valid OpenPGP public key (${e.message})`)
    }
  }
  if (keys) {
    const merged = await readOwnKeys(acct).catch(() => [])
    for (const k of keys) {
      const at = merged.findIndex((m) => m.getFingerprint() === k.getFingerprint())
      if (at === -1) merged.push(k)
      else merged[at] = k
    }
    writeOwnKeys(acct, merged)
    for (const u of unlockedKeys) remember(u)
  }
  if (pubs) {
    const known = await readPublicKeys()
    const byFp = new Map(known.map(k => [k.getFingerprint(), k]))
    for (const p of pubs) {
      const fp = p.getFingerprint()
      byFp.set(fp, byFp.has(fp) ? await byFp.get(fp).update(p.toPublic()).catch(() => byFp.get(fp)) : p.toPublic())
    }
    writePublicKeys([...byFp.values()])
  }
  return pgpState(acct)
}

export const MIN_NEW_PASSPHRASE = 8

export class PgpKeyError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

const generating = new Set()

export function checkNewPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_NEW_PASSPHRASE || passphrase.length > 200) {
    throw new PgpKeyError(`Use a passphrase of ${MIN_NEW_PASSPHRASE} to 200 characters`)
  }
}

export async function generatePgp(acct, passphrase) {
  if (!acct) throw new PgpKeyError('No account configured')
  checkNewPassphrase(passphrase)
  const file = keyFileFor(acct)
  if (hasOwnKey(acct) || generating.has(file)) throw new PgpKeyError('This account already has a private key', 409)
  generating.add(file)
  try {
    const name = String(acct.name || '').replace(/[<>()\r\n]+/g, ' ').trim()
    const { privateKey } = await openpgp.generateKey({ type: 'ecc', userIDs: [{ name: name || undefined, email: acct.email }], passphrase, format: 'armored' })
    if (hasOwnKey(acct)) throw new PgpKeyError('This account already has a private key', 409)
    return await savePgp(acct, { privateAsc: privateKey, passphrase })
  } finally {
    generating.delete(file)
  }
}

export async function ownKey(acct, fingerprint) {
  const key = (await readOwnKeys(acct)).find((k) => sameFp(k, fingerprint))
  if (!key) throw new PgpKeyError('Key not found', 404)
  return key
}

export async function exportOwnKey(acct, fingerprint, part) {
  const key = await ownKey(acct, fingerprint)
  if (part === 'public') return key.toPublic().armor()
  if (key.isDecrypted()) throw new PgpKeyError('This key has no passphrase and is not written to a file', 409)
  return key.armor()
}

function writePublicKeys(keys) {
  if (!keys.length) { try { fs.unlinkSync(PGP_PUBLIC_FILE) } catch {} ; return }
  writeFileAtomic(PGP_PUBLIC_FILE, keys.map(k => k.armor().trim()).join('\n\n') + '\n', { mode: 0o600 })
}

const sameFp = (k, fingerprint) => k.getFingerprint().toUpperCase() === String(fingerprint || '').toUpperCase()

async function forgetUnlocked(keys) {
  const inUse = await fingerprintsInUse()
  for (const k of keys) if (!inUse.has(k.getFingerprint())) unlocked.delete(k.getFingerprint())
}

export async function deletePgp(acct) {
  if (acct) {
    const keys = await readOwnKeys(acct).catch(() => [])
    try { fs.unlinkSync(keyFileFor(acct)) } catch {}
    await forgetUnlocked(keys)
  }
  return pgpState(acct)
}

export async function deleteOwnKey(acct, fingerprint) {
  const keys = await readOwnKeys(acct)
  const gone = keys.filter((k) => sameFp(k, fingerprint))
  if (!gone.length) return false
  writeOwnKeys(acct, keys.filter((k) => !sameFp(k, fingerprint)))
  await forgetUnlocked(gone)
  return true
}

export async function setDefaultOwnKey(acct, fingerprint) {
  const keys = await readOwnKeys(acct)
  const at = keys.findIndex((k) => sameFp(k, fingerprint))
  if (at === -1) return false
  writeOwnKeys(acct, [keys[at], ...keys.filter((_, i) => i !== at)])
  return true
}

async function fingerprintsInUse() {
  const fps = new Set()
  for (const a of state.accounts) {
    for (const k of await readOwnKeys(a).catch(() => [])) fps.add(k.getFingerprint())
  }
  return fps
}

export async function removeAccountKey(acct) {
  return deletePgp(acct)
}

export async function listPublicKeys() {
  const out = []
  for (const k of await readPublicKeys()) {
    out.push({
      fingerprint: k.getFingerprint().toUpperCase(),
      userIds: userIdsOf(k),
      canEncrypt: !!(await k.getEncryptionKey().catch(() => null))
    })
  }
  return out
}

export async function deletePublicKeys(fingerprint) {
  if (!fingerprint) { try { fs.unlinkSync(PGP_PUBLIC_FILE) } catch {} ; return true }
  const keys = await readPublicKeys()
  const left = keys.filter(k => k.getFingerprint().toUpperCase() !== String(fingerprint).toUpperCase())
  if (left.length === keys.length) return false
  writePublicKeys(left)
  return true
}

export async function unlockFromPassphrase(acct, passphrase) {
  if (typeof passphrase !== 'string' || !passphrase) throw new Error('bad_passphrase')
  const keys = await readOwnKeys(acct)
  if (!keys.length) throw new Error('no_private_key')
  const protectedKeys = keys.filter((k) => !k.isDecrypted())
  if (!protectedKeys.length) return
  const locked = protectedKeys.filter((k) => !unlockedFor(k))
  let opened = 0
  for (const k of locked.length ? locked : protectedKeys) {
    try { remember(await decryptWithPassphrase(k, passphrase)); opened++ } catch { }
  }
  if (!opened) throw new BadPassphraseError()
}

function outsideOf(text, html) {
  const rest = String(text || '').trim()
  return rest || html ? { outside: { text: rest, html: !!html } } : {}
}

function textAround(text, { start, end }, html) {
  return outsideOf(`${text.slice(0, start).trimEnd()}\n${text.slice(end).trimStart()}`, html)
}

function encryptedText(text, html) {
  const found = armoredBlock(text, 'MESSAGE')
  return found ? { armored: found.block, hide: [], ...textAround(text, found, html) } : null
}

function clearsignedText(text, html) {
  const found = armoredBlock(text, 'SIGNED MESSAGE', 'SIGNATURE')
  return found ? { clearsigned: found.block, hide: [], ...textAround(text, found, html) } : null
}

const encryptedBlock = (text) => armoredBlock(text, 'MESSAGE')?.block ?? null

export function findPgpPayload(parsed, source) {
  const ct = parsed && parsed.headers && parsed.headers.get && parsed.headers.get('content-type')
  const atts = (parsed && parsed.attachments) || []
  const text = (parsed && parsed.text) || ''
  const html = (parsed && parsed.html) || ''
  const isPgpMime = ct && ct.value === 'multipart/encrypted' && /application\/pgp-encrypted/i.test(String(ct.params && ct.params.protocol))
  const ctlIdx = atts.findIndex(a => /application\/pgp-encrypted/i.test(a.contentType || '') &&
    !!a.content && /^\s*Version:\s*1\s*$/i.test(a.content.subarray(0, 256).toString('utf-8')))
  if (isPgpMime || ctlIdx !== -1) {
    let armored = null
    const dataIdx = atts.findIndex((a, i) => i !== ctlIdx && a.content && (armored = encryptedBlock(a.content.toString('utf-8'))) !== null)
    if (dataIdx !== -1) {
      return { armored, mime: true, hide: [ctlIdx, dataIdx].filter(i => i >= 0), ...outsideOf(text, html) }
    }
  }
  const isSigned = ct && ct.value === 'multipart/signed' && /application\/pgp-signature/i.test(String(ct.params && ct.params.protocol))
  if (isSigned && source) {
    const sigIdx = atts.findIndex(a => /application\/pgp-signature/i.test(a.contentType || ''))
    const part = splitSignedPart(source, ct.params.boundary)
    if (sigIdx !== -1 && part) {
      return { signed: { ...part, signature: atts[sigIdx].content.toString('utf-8') }, hide: [sigIdx] }
    }
  }
  const inline = encryptedText(text, html)
  if (inline) return { ...inline, mime: false }
  return encryptedAscWrapper(atts, text) || clearsignedText(text, html)
}

const MAX_WRAPPER_NOTE_CHARS = 300

function encryptedAscWrapper(atts, text) {
  const found = []
  atts.forEach((a, i) => {
    if (/^encrypted\.asc$/i.test(a.filename || '') && a.content) {
      const armored = encryptedBlock(a.content.toString('utf-8'))
      if (armored) found.push({ i, armored })
    }
  })
  if (found.length !== 1) return null
  const note = text.trim()
  if (note && (note.length > MAX_WRAPPER_NOTE_CHARS || !/pgp/i.test(note))) return null
  return { armored: found[0].armored, mime: undefined, hide: [found[0].i] }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function splitSignedPart(source, boundary) {
  if (!boundary) return null
  const bytes = Buffer.from(source)
  const raw = bytes.toString('latin1')
  const headEnd = raw.search(/\r?\n\r?\n/)
  if (headEnd === -1) return null
  const body = raw.slice(headEnd)
  const b = escapeRe(boundary)
  const open = new RegExp(`(?:^|\\r?\\n)--${b}[ \\t]*\\r?\\n`).exec(body)
  if (!open) return null
  const start = headEnd + open.index + open[0].length
  const close = new RegExp(`\\r?\\n--${b}(?:--)?[ \\t]*(?:\\r?\\n|$)`).exec(raw.slice(start))
  if (!close) return null
  const end = start + close.index
  return { data: bytes.subarray(start, end), rest: Buffer.concat([bytes.subarray(0, start), bytes.subarray(end)]) }
}

export function signedPart(source, boundary) {
  return splitSignedPart(source, boundary)?.data ?? null
}

function signedMessage(signed) {
  signed.message ??= parseMessageSource(signed.data)
  return signed.message
}

export async function coveredMessage(parsed, source, payload = findPgpPayload(parsed, source)) {
  if (!payload) return parsed
  return payload.signed ? signedMessage(payload.signed) : { attachments: [] }
}

async function verificationKeys() {
  const own = []
  for (const a of state.accounts) {
    for (const k of await readOwnKeys(a).catch(() => [])) own.push(k.toPublic())
  }
  return [...own, ...await readPublicKeys()]
}

export async function encryptionCandidates() {
  return verificationKeys()
}

async function verifyDetached({ data, signature }) {
  try {
    const keys = await verificationKeys()
    const res = await openpgp.verify({
      message: await openpgp.createMessage({ binary: new Uint8Array(data) }),
      signature: await openpgp.readSignature({ armoredSignature: signature }),
      verificationKeys: keys
    })
    return await signatureStatus(res.signatures, keys)
  } catch {
    return { verified: false, signer: null, signerAddresses: [] }
  }
}

async function readSigned(signed) {
  const [status, message, rest] = await Promise.all([verifyDetached(signed), signedMessage(signed), parseMessageSource(signed.rest).catch(() => ({}))])
  const attachments = message.attachments || []
  return {
    encrypted: false, signed: true, ...status,
    text: message.text || '', html: message.html || '',
    attachments: listAttachments(attachments), parts: attachments.map((a) => a.content),
    ...outsideOf(rest.text, rest.html)
  }
}

async function readClearsigned({ clearsigned, outside }) {
  try {
    const message = await openpgp.readCleartextMessage({ cleartextMessage: clearsigned })
    const keys = await verificationKeys()
    const res = await openpgp.verify({ message, verificationKeys: keys })
    return { encrypted: false, signed: true, ...await signatureStatus(res.signatures, keys), text: message.getText(), html: '', attachments: [], parts: [], ...(outside ? { outside } : {}) }
  } catch {
    return { encrypted: false, signed: true, verified: false, signer: null, signerAddresses: [] }
  }
}

export function publicBlocks(text) {
  const blocks = armoredBlocks(text, 'PUBLIC KEY BLOCK')
  return blocks.length ? blocks : null
}

async function readArmoredKeys(text, { lenient = false } = {}) {
  const blocks = publicBlocks(String(text))
  if (!blocks) {
    if (lenient) return []
    throw new Error('no -----BEGIN PGP PUBLIC KEY BLOCK----- found')
  }
  const keys = []
  for (const b of blocks) {
    try {
      keys.push(...await openpgp.readKeys({ armoredKeys: b }))
    } catch (e) {
      if (!lenient) throw e
    }
  }
  return keys
}

function readPublicKeys() {
  if (!fs.existsSync(PGP_PUBLIC_FILE)) return Promise.resolve([])
  return readArmoredKeys(fs.readFileSync(PGP_PUBLIC_FILE, 'utf-8'), { lenient: true }).catch(() => [])
}

function looksLikeMime(s) {
  return /^(?:[\w-]+:[^\r\n]*\r?\n(?:[ \t][^\r\n]*\r?\n)*)*content-type:/i.test(s.trimStart())
}

const keyIdOf = (signature) => (signature.keyID && signature.keyID.toHex && signature.keyID.toHex()) || null

async function certifiedAddresses(key) {
  const addresses = []
  for (const user of key.users) {
    const email = user.userID && user.userID.email
    if (email && await user.verify().then(() => true, () => false)) addresses.push(email.trim().toLowerCase())
  }
  return addresses
}

async function signerAddressesOf(signature, keys) {
  const matching = keys.filter((k) => k.getKeys(signature.keyID).length > 0)
  if (new Set(matching.map((k) => k.getFingerprint())).size !== 1) return []
  return (await Promise.all(matching.map(certifiedAddresses))).flat()
}

async function signatureStatus(signatures, keys) {
  let verified = null
  let signer = null
  let unverifiedSigner = null
  const addresses = new Set()
  for (const s of signatures || []) {
    unverifiedSigner = unverifiedSigner || keyIdOf(s)
    try {
      await s.verified
      verified = true
      signer = signer || keyIdOf(s)
      for (const a of await signerAddressesOf(s, keys)) addresses.add(a)
    } catch (e) {
      if (verified === null && !/could not find signing key/i.test(String(e && e.message))) verified = false
    }
  }
  return { verified, signer: signer || unverifiedSigner, signerAddresses: [...addresses] }
}

export async function processPgp(input, acct) {
  const payload = typeof input === 'string' ? encryptedText(input, '') || clearsignedText(input, '') : input
  if (!payload) return null
  if (payload.signed) return readSigned(payload.signed)
  if (payload.clearsigned) return readClearsigned(payload)
  const outside = payload.outside ? { outside: payload.outside } : {}
  const armored = payload.armored
  try {
    const outer = await openpgp.readMessage({ armoredMessage: armored })
    const found = await decryptionKeysFor(acct, outer)
    let viaGnupg = null
    if (found.error) {
      const g = await gnupgFallback(found, outer)
      if (g && g.use) {
        const r = await gnupgDecrypt(armored, { maxBytes: MAX_DECRYPTED_BYTES })
        if (!r.ok) return { encrypted: true, decrypted: false, armored, error: r.error }
        viaGnupg = r
      } else {
        const why = g || found
        return { encrypted: true, decrypted: false, armored, error: why.error, ...(why.keyIds ? { keyIds: why.keyIds } : {}), ...(why.gnupgKey ? { gnupgKey: why.gnupgKey } : {}) }
      }
    }
    const innerKeys = await allUsableOwnKeys(acct)
    let current = armored
    const verifyWith = await verificationKeys()
    let signatures = null
    let plain = ''
    for (let depth = 0; depth <= MAX_PGP_NESTING; depth++) {
      let data
      if (depth === 0 && viaGnupg) {
        plain = viaGnupg.data.toString('utf-8')
        const inner = encryptedBlock(plain)
        if (inner && innerKeys.length) { current = inner; continue }
        break
      }
      try {
        const msg = depth === 0 ? outer : await openpgp.readMessage({ armoredMessage: current })
        const res = await openpgp.decrypt({ message: msg, decryptionKeys: depth === 0 ? found.keys : innerKeys, verificationKeys: verifyWith, expectSigned: false, config: { maxDecompressedMessageSize: MAX_DECRYPTED_BYTES } })
        data = res.data
        if (depth === 0) signatures = res.signatures
      } catch (err) {
        if (depth === 0) throw err
        break
      }
      plain = typeof data === 'string' ? data : new TextDecoder().decode(data)
      const inner = encryptedBlock(plain)
      if (inner && depth < MAX_PGP_NESTING) {
        current = inner
        continue
      }
      break
    }
    let text = '', html = ''
    const attachments = []
    const parts = []
    const mime = payload.mime === undefined ? looksLikeMime(plain) : payload.mime
    if (mime) {
      try {
        const parsed = await simpleParser(Buffer.from(plain, 'utf-8'))
        text = (parsed.text || '').replace(/[\u200C\u200D\u200B-\u200F\uFEFF]/g, '')
        html = parsed.html || ''
        for (const att of parsed.attachments || []) {
          parts.push(att.content)
          attachments.push({
            filename: att.filename || `attachment-${attachments.length + 1}`,
            contentType: att.contentType || att.mimeType || '',
            size: att.content?.length || 0,
            contentId: att.contentId || undefined,
            ...(isEncryptedFile(att) ? { encrypted: true } : {})
          })
        }
      } catch {}
      if (!text && !html && !attachments.length) text = plain.trim()
    } else {
      text = plain.trimEnd()
    }
    if (viaGnupg) {
      return { encrypted: true, decrypted: true, text, html, attachments, parts, signed: viaGnupg.signed, verified: viaGnupg.verified, signer: viaGnupg.signer, signerAddresses: viaGnupg.signerAddresses, via: 'gnupg', ...outside }
    }
    const status = await signatureStatus(signatures, verifyWith)
    return { encrypted: true, decrypted: true, text, html, attachments, parts, signed: !!(signatures && signatures.length), ...status, ...outside }
  } catch (err) {
    return { encrypted: true, decrypted: false, armored, error: err.message }
  }
}

const ARMORED_START = /^(?:\uFEFF)?\s*-----BEGIN PGP MESSAGE-----/

export async function decryptFile(content, acct) {
  let bytes = Buffer.from(content)
  let filename = ''
  let signatures = []
  const verifyWith = await verificationKeys()
  for (let depth = 0; depth <= MAX_PGP_NESTING; depth++) {
    const head = bytes.subarray(0, 256).toString('utf-8')
    const armored = ARMORED_START.test(head)
    if (depth > 0 && !armored) break
    try {
      const message = armored
        ? await openpgp.readMessage({ armoredMessage: bytes.toString('utf-8').replace(/^\uFEFF/, '') })
        : await openpgp.readMessage({ binaryMessage: bytes })
      let keys
      if (depth === 0) {
        const found = await decryptionKeysFor(acct, message)
        if (found.error) {
          const g = await gnupgFallback(found, message)
          if (g && g.use) {
            const r = await gnupgDecrypt(bytes, { maxBytes: MAX_DECRYPTED_BYTES })
            if (!r.ok) return { decrypted: false, error: r.error === 'gpg_failed' ? 'pgp_decrypt_failed' : r.error }
            return { decrypted: true, data: r.data, filename: r.filename, signed: r.signed, verified: r.verified, signer: r.signer, signerAddresses: r.signerAddresses, via: 'gnupg' }
          }
          const why = g || found
          return { decrypted: false, error: why.error, ...(why.keyIds ? { keyIds: why.keyIds } : {}), ...(why.gnupgKey ? { gnupgKey: why.gnupgKey } : {}) }
        }
        keys = found.keys
      } else {
        keys = await allUsableOwnKeys(acct)
      }
      const res = await openpgp.decrypt({ message, decryptionKeys: keys, verificationKeys: verifyWith, format: 'binary', expectSigned: false, config: { maxDecompressedMessageSize: MAX_DECRYPTED_BYTES } })
      bytes = Buffer.from(res.data)
      filename = res.filename || filename
      if (depth === 0) signatures = res.signatures || []
    } catch (err) {
      if (depth === 0) return { decrypted: false, error: 'pgp_decrypt_failed' }
      break
    }
  }
  return { decrypted: true, data: bytes, filename, signed: signatures.length > 0, ...await signatureStatus(signatures, verifyWith) }
}

const TYPE_BY_EXTENSION = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  log: 'text/plain', json: 'application/json', xml: 'application/xml', html: 'text/html', htm: 'text/html',
  ics: 'text/calendar', vcf: 'text/vcard', eml: 'message/rfc822', zip: 'application/zip',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet'
}
const EXTENSION_BY_TYPE = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'text/plain': 'txt' }

const extensionOf = (name) => {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ''))
  return m ? m[1].toLowerCase() : ''
}

function sniffType(data) {
  const ascii = data.subarray(0, 16).toString('latin1')
  if (ascii.startsWith('%PDF-')) return 'application/pdf'
  if (ascii.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return 'image/gif'
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp'
  return null
}

function utf8Text(data) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    return text.includes('\u0000') ? null : text
  } catch { return null }
}

export async function decryptedFileInfo(name, literalName, data) {
  const bytes = Buffer.from(data)
  const stripped = String(name || '').replace(/\.(?:asc|gpg|pgp)$/i, '') || 'decrypted'
  const ownType = TYPE_BY_EXTENSION[extensionOf(stripped)]
  if (ownType) return { filename: stripped, contentType: ownType, data: bytes, parts: [] }
  const text = utf8Text(bytes)
  if (text !== null && looksLikeMime(text)) {
    const parsed = await simpleParser(bytes).catch(() => null)
    const body = parsed ? (parsed.text || '').trim() : ''
    const parts = (parsed?.attachments || []).map((a, i) => ({
      filename: a.filename || `attachment-${i + 1}`,
      contentType: a.contentType || 'application/octet-stream',
      content: a.content
    }))
    if (body || parts.length) return { filename: `${stripped}.txt`, contentType: 'text/plain', data: Buffer.from(body + '\n', 'utf-8'), parts }
  }
  const type = TYPE_BY_EXTENSION[extensionOf(literalName)] || sniffType(bytes) || (text !== null ? 'text/plain' : 'application/octet-stream')
  const ext = extensionOf(stripped) ? '' : (EXTENSION_BY_TYPE[type] || extensionOf(literalName))
  return { filename: ext ? `${stripped}.${ext}` : stripped, contentType: type, data: bytes, parts: [] }
}
