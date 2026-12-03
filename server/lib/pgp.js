import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import * as openpgp from 'openpgp'
import { simpleParser } from 'mailparser'
import { DATA_DIR, state, getSetting } from './state.js'
import { secretKeyFor, gnupgDecrypt } from './gnupg.js'
import { isEncryptedFile } from './attachments.js'
import { writeFileAtomic, removeStaleTempFiles } from './jsonFile.js'

// Every account has its own private key: DATA_DIR/pgp-keys/<account id>.asc
// (mode 0600). The public keys of other people (to verify their signatures
// and to encrypt to them) are one shared keyring, pgp_publics.asc.
//
// Passphrases are never persisted. An unlocked key lives in memory only,
// with a 15-minute sliding TTL. It is keyed by fingerprint: two accounts
// that hold the same key (e.g. after the migration below) unlock and lock
// together.
export const PGP_KEY_DIR = path.join(DATA_DIR, 'pgp-keys')
// Before keys belonged to accounts there was one key for all of them.
export const LEGACY_PRIVATE_FILE = path.join(DATA_DIR, 'pgp_private.asc')
const PGP_PUBLIC_FILE = path.join(DATA_DIR, 'pgp_publics.asc')
const KEY_TTL_MS = 15 * 60 * 1000
// A sender can compress a huge plaintext into a tiny encrypted message
// (622 KB -> 450 MB, ~2 GB RSS per open). No real mail is this large.
export const MAX_DECRYPTED_BYTES = 32 * 1024 * 1024
/** How many nested encryption layers processPgp peels off (encrypt-of-encrypt). */
const MAX_PGP_NESTING = 5
/** fingerprint -> { key: decrypted PrivateKey, expiresAt } */
const unlocked = new Map()

if (fs.existsSync(path.join(DATA_DIR, 'pgp_passphrase.txt'))) {
  console.warn('pgp_passphrase.txt is no longer used; delete it')
}

const PGP_ARMOR_RE = /-----BEGIN PGP (?:MESSAGE|SIGNED MESSAGE|ENCRYPTED MESSAGE)[\s\S]*?-----END PGP (?:MESSAGE|SIGNED MESSAGE|ENCRYPTED MESSAGE)[\s\S]*?-----/

/** The key file of an account. Ids that are not plain file names are hashed. */
export function keyFileFor(acct) {
  const id = String((acct && (acct.id || acct.email)) || '')
  const safe = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/.test(id)
    ? id
    : crypto.createHash('sha256').update(id).digest('hex')
  return path.join(PGP_KEY_DIR, `${safe}.asc`)
}

// Key files are written like the state files (temp file, fsync, rename: a
// crash leaves the old key or the new one, never half of one). A temp file
// that a killed save left behind holds the whole key: remove it at start.
removeStaleTempFiles(DATA_DIR, ['pgp_publics.asc', 'pgp_private.asc'])
try {
  const keyTemps = fs.readdirSync(PGP_KEY_DIR)
    .map((n) => /^(.+\.asc)\.\d+\.tmp$/.exec(n))
    .filter(Boolean)
    .map((m) => m[1])
  if (keyTemps.length) removeStaleTempFiles(PGP_KEY_DIR, keyTemps)
} catch { /* no pgp-keys directory yet */ }

function writePrivate(file, armored) {
  fs.mkdirSync(PGP_KEY_DIR, { recursive: true, mode: 0o700 })
  writeFileAtomic(file, armored, { mode: 0o600 })
}

/**
 * Migration from the single global key (pgp_private.asc). That key used to
 * decrypt the mail of every account, so it is copied to every account that
 * has no key of its own yet: nothing that could be read before becomes
 * unreadable. (Giving it only to the account whose address is in the key
 * would lock users out of mail sent to an alias or forwarded into another
 * account.) The user can remove it from accounts it does not belong to.
 * The legacy file is deleted only after every copy was written and read
 * back. Without any account yet, the file stays until the first one exists.
 */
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

const PRIVATE_BLOCK_RE = /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?-----END PGP PRIVATE KEY BLOCK-----/g

/** Every private key in an armored text: several blocks, and several keys in
 * one block (what `gpg --export-secret-keys --armor` writes for two keys).
 * openpgp's readPrivateKey reads only the first key of the first block. */
async function readPrivateKeysIn(text) {
  const blocks = String(text).match(PRIVATE_BLOCK_RE)
  if (!blocks) throw new Error('no -----BEGIN PGP PRIVATE KEY BLOCK----- found')
  const byFp = new Map()
  for (const b of blocks) {
    for (const k of await openpgp.readPrivateKeys({ armoredKeys: b })) {
      if (!byFp.has(k.getFingerprint())) byFp.set(k.getFingerprint(), k)
    }
  }
  return [...byFp.values()]
}

/** The private keys of an account, the default (signing) key first. */
async function readOwnKeys(acct) {
  migrateLegacyKey()
  if (!acct) return []
  const f = keyFileFor(acct)
  if (!fs.existsSync(f)) return []
  return readPrivateKeysIn(fs.readFileSync(f, 'utf-8'))
}

/** The default key of an account: the one that signs. */
async function readOwnKey(acct) {
  return (await readOwnKeys(acct))[0] || null
}

/** Keys exactly as they were given (protected ones stay protected), one
 * armored block each; never a key unlocked in memory. */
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

/** A key ready to use: itself when unprotected, its unlocked copy, or null. */
const usable = (k) => (k.isDecrypted() ? k : unlockedFor(k))

/**
 * The account's default private key ready for signing: the unprotected key
 * itself, the unlocked copy of a protected one, or null (no key, or locked).
 * `{ key, locked }` tells the two null cases apart.
 */
export async function usableOwnKey(acct) {
  const k = await readOwnKey(acct)
  if (!k) return { key: null, locked: false, own: null }
  const u = usable(k)
  return { key: u, locked: !u, own: k }
}

/** Key IDs of a key and its subkeys (lower-case hex). */
const keyIdsOf = (k) => [k, ...k.subkeys].map((s) => s.getKeyID().toHex())

/**
 * The own keys that can decrypt `message` (an openpgp Message): the keys of
 * the account whose key or subkey IDs the message is encrypted to.
 *   { keys }                          usable keys (unlocked or unprotected)
 *   { error: 'pgp_no_key' }           the account has no private key
 *   { error: 'pgp_locked' }           a matching key is there but locked
 *   { error: 'pgp_wrong_key', keyIds } none of the account's keys matches
 * A message for an anonymous recipient (wildcard key ID) is tried with all.
 */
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

/**
 * Mail none of the account's keys can open (`found` from decryptionKeysFor:
 * no key, or not encrypted to one of them): GnuPG on this computer may hold
 * the key. Returns
 *   { use: true }                                   decrypt with gpg (the owner said yes)
 *   { error: 'pgp_gnupg_available', keyIds, gnupgKey }  ask the owner once
 *   null                                            leave `found`'s error as it is
 */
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

/** Every usable own key (for inner layers of a nested message). */
async function allUsableOwnKeys(acct) {
  return (await readOwnKeys(acct)).map(usable).filter(Boolean)
}

/** Lock the keys of `acct` (every account holding the same key), or all keys. */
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
    // The default key, as before several keys were possible.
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

/** openpgp's "Incorrect key passphrase" etc. → one message a user understands. */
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

/**
 * Add private keys to `acct` and/or public keys to the shared keyring.
 * `privateAsc` may hold several keys (several blocks, or one export of
 * many); they are added to the account's keys (a key already there is
 * replaced by the new copy, keeping its place), so the first key stays the
 * default. Everything is validated first: a key that does not parse, a
 * public key pasted as private key, or a passphrase that unlocks none of the
 * protected keys leaves the stored files untouched. The passphrase only
 * unlocks keys in memory; it is never written anywhere.
 */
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
        try { unlockedKeys.push(await decryptWithPassphrase(k, passphrase)) } catch { /* another key's passphrase */ }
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
      // A newer copy of a known key (new user ID, extended expiry) is merged in.
      byFp.set(fp, byFp.has(fp) ? await byFp.get(fp).update(p.toPublic()).catch(() => byFp.get(fp)) : p.toPublic())
    }
    writePublicKeys([...byFp.values()])
  }
  return pgpState(acct)
}

function writePublicKeys(keys) {
  if (!keys.length) { try { fs.unlinkSync(PGP_PUBLIC_FILE) } catch {} ; return }
  writeFileAtomic(PGP_PUBLIC_FILE, keys.map(k => k.armor().trim()).join('\n\n') + '\n', { mode: 0o600 })
}

const sameFp = (k, fingerprint) => k.getFingerprint().toUpperCase() === String(fingerprint || '').toUpperCase()

/** Forget an unlocked key unless another account still holds it. */
async function forgetUnlocked(keys) {
  const inUse = await fingerprintsInUse()
  for (const k of keys) if (!inUse.has(k.getFingerprint())) unlocked.delete(k.getFingerprint())
}

/** Remove the private keys of `acct` (other accounts keep theirs). */
export async function deletePgp(acct) {
  if (acct) {
    const keys = await readOwnKeys(acct).catch(() => [])
    try { fs.unlinkSync(keyFileFor(acct)) } catch {}
    await forgetUnlocked(keys)
  }
  return pgpState(acct)
}

/** Remove one private key of `acct`; false when it has no such key. */
export async function deleteOwnKey(acct, fingerprint) {
  const keys = await readOwnKeys(acct)
  const gone = keys.filter((k) => sameFp(k, fingerprint))
  if (!gone.length) return false
  writeOwnKeys(acct, keys.filter((k) => !sameFp(k, fingerprint)))
  await forgetUnlocked(gone)
  return true
}

/** Make one private key of `acct` the default (signing) key; false when it has no such key. */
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

/** Account removed: its keys go with it. */
export async function removeAccountKey(acct) {
  return deletePgp(acct)
}

/** The shared keyring: one entry per key, for Settings. */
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

/** Remove one key (by fingerprint) from the keyring, or all of them. */
export async function deletePublicKeys(fingerprint) {
  if (!fingerprint) { try { fs.unlinkSync(PGP_PUBLIC_FILE) } catch {} ; return true }
  const keys = await readPublicKeys()
  const left = keys.filter(k => k.getFingerprint().toUpperCase() !== String(fingerprint).toUpperCase())
  if (left.length === keys.length) return false
  writePublicKeys(left)
  return true
}

/** Unlock every locked key of `acct` this passphrase opens (keys may have
 * different passphrases). Throws BadPassphraseError when it opens none. */
export async function unlockFromPassphrase(acct, passphrase) {
  if (typeof passphrase !== 'string' || !passphrase) throw new Error('bad_passphrase')
  const keys = await readOwnKeys(acct)
  if (!keys.length) throw new Error('no_private_key')
  const protectedKeys = keys.filter((k) => !k.isDecrypted())
  if (!protectedKeys.length) return
  // The locked keys; when all are unlocked already, still check it (a wrong
  // passphrase is reported as wrong, and a right one renews the unlock).
  const locked = protectedKeys.filter((k) => !unlockedFor(k))
  let opened = 0
  for (const k of locked.length ? locked : protectedKeys) {
    try { remember(await decryptWithPassphrase(k, passphrase)); opened++ } catch { /* another key's passphrase */ }
  }
  if (!opened) throw new BadPassphraseError()
}

const ARMORED_MESSAGE_RE = /-----BEGIN PGP MESSAGE-----[\s\S]*?-----END PGP MESSAGE-----/
const CLEARSIGNED_RE = /-----BEGIN PGP SIGNED MESSAGE-----[\s\S]*?-----END PGP SIGNATURE-----/

/**
 * Where the OpenPGP payload of a parsed message is (mailparser result):
 *   PGP/MIME (RFC 3156 multipart/encrypted): the application/octet-stream
 *     part next to the application/pgp-encrypted "Version: 1" part; both are
 *     internal and not shown as attachments (`hide` = their indexes).
 *   PGP/MIME signed (RFC 3156 multipart/signed): needs the raw `source`,
 *     as the signature covers the exact bytes of the first body part;
 *     returns { signed: { data, signature }, hide: [signature.asc] }.
 *   inline: an armored block inside the text/plain body.
 * Returns { armored, mime, hide } / { signed, hide } or null.
 */
export function findPgpPayload(parsed, source) {
  const ct = parsed && parsed.headers && parsed.headers.get && parsed.headers.get('content-type')
  const atts = (parsed && parsed.attachments) || []
  const isPgpMime = ct && ct.value === 'multipart/encrypted' && /application\/pgp-encrypted/i.test(String(ct.params && ct.params.protocol))
  // The control part holds "Version: 1" (RFC 3156 section 4). An encrypted
  // file that a mailer typed application/pgp-encrypted (common for .pgp and
  // .asc) is not one: taking it as the control part would replace the
  // sender's text with the file and hide the file.
  const ctlIdx = atts.findIndex(a => /application\/pgp-encrypted/i.test(a.contentType || '') &&
    !!a.content && /^\s*Version:\s*1\s*$/i.test(a.content.subarray(0, 256).toString('utf-8')))
  if (isPgpMime || ctlIdx !== -1) {
    const dataIdx = atts.findIndex((a, i) => i !== ctlIdx && a.content && ARMORED_MESSAGE_RE.test(a.content.toString('utf-8')))
    if (dataIdx !== -1) {
      const armored = atts[dataIdx].content.toString('utf-8').match(ARMORED_MESSAGE_RE)[0]
      return { armored, mime: true, hide: [ctlIdx, dataIdx].filter(i => i >= 0) }
    }
  }
  const isSigned = ct && ct.value === 'multipart/signed' && /application\/pgp-signature/i.test(String(ct.params && ct.params.protocol))
  if (isSigned && source) {
    const sigIdx = atts.findIndex(a => /application\/pgp-signature/i.test(a.contentType || ''))
    const data = signedPart(source, ct.params.boundary)
    if (sigIdx !== -1 && data !== null) {
      return { signed: { data, signature: atts[sigIdx].content.toString('utf-8') }, hide: [sigIdx] }
    }
  }
  const text = (parsed && parsed.text) || ''
  const m = text.match(ARMORED_MESSAGE_RE)
  if (m) return { armored: m[0], mime: false, hide: [], text }
  return encryptedAscWrapper(atts, text)
}

// The visible text next to a wrapped encrypted.asc that may be replaced by the
// decrypted message: nothing, or a short note like "This is an OpenPGP/MIME
// encrypted message". Anything else is something the sender wrote.
const MAX_WRAPPER_NOTE_CHARS = 300

/**
 * A PGP/MIME entity sent as a plain `encrypted.asc` attachment, without the
 * application/pgp-encrypted control part (a gateway rewrote multipart/encrypted
 * into multipart/mixed, or a client sent it that way). Taken as the message
 * only when it is the one such file and the outer text is empty or a short PGP
 * note; otherwise the file stays an attachment the user can decrypt.
 */
function encryptedAscWrapper(atts, text) {
  const found = []
  atts.forEach((a, i) => {
    if (/^encrypted\.asc$/i.test(a.filename || '') && a.content) {
      const armored = a.content.toString('utf-8').match(ARMORED_MESSAGE_RE)
      if (armored) found.push({ i, armored: armored[0] })
    }
  })
  if (found.length !== 1) return null
  const note = text.trim()
  if (note && (note.length > MAX_WRAPPER_NOTE_CHARS || !/pgp/i.test(note))) return null
  return { armored: found[0].armored, mime: undefined, hide: [found[0].i] }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The first body part of a top-level multipart (headers + body, exactly as
 * in the source): from after the first delimiter line up to, not including,
 * the line break before the next delimiter (RFC 3156 section 5).
 */
export function signedPart(source, boundary) {
  if (!boundary) return null
  const raw = Buffer.isBuffer(source) ? source.toString('utf-8') : String(source)
  const headEnd = raw.search(/\r?\n\r?\n/)
  if (headEnd === -1) return null
  const body = raw.slice(headEnd)
  const b = escapeRe(boundary)
  const open = new RegExp(`(?:^|\\r?\\n)--${b}[ \\t]*\\r?\\n`).exec(body)
  if (!open) return null
  const start = open.index + open[0].length
  const close = new RegExp(`\\r?\\n--${b}(?:--)?[ \\t]*(?:\\r?\\n|$)`).exec(body.slice(start))
  if (!close) return null
  return body.slice(start, start + close.index)
}

/** Keys that can verify a signature: the keyring and every account's own key. */
async function verificationKeys() {
  const own = []
  for (const a of state.accounts) {
    for (const k of await readOwnKeys(a).catch(() => [])) own.push(k.toPublic())
  }
  return [...own, ...await readPublicKeys()]
}

/** All public keys a mail can be encrypted to: keyring + accounts' own keys. */
export async function encryptionCandidates() {
  return verificationKeys()
}

/** RFC 3156 multipart/signed: check the detached signature over the part. */
async function verifyDetached({ data, signature }) {
  try {
    const res = await openpgp.verify({
      message: await openpgp.createMessage({ text: data }),
      signature: await openpgp.readSignature({ armoredSignature: signature }),
      verificationKeys: await verificationKeys()
    })
    return { encrypted: false, signed: true, ...await signatureStatus(res.signatures) }
  } catch {
    return { encrypted: false, signed: true, verified: false, signer: null }
  }
}

const PUBLIC_BEGIN = '-----BEGIN PGP PUBLIC KEY BLOCK-----'
const PUBLIC_END = '-----END PGP PUBLIC KEY BLOCK-----'

/** The armored public key blocks in a text, by index scans: a lazy regex
 * rescans to the end from every BEGIN without an END (quadratic on a paste
 * of many BEGIN lines). null when there is none, like String#match. */
export function publicBlocks(text) {
  const blocks = []
  let from = 0
  for (;;) {
    const start = text.indexOf(PUBLIC_BEGIN, from)
    if (start < 0) break
    const end = text.indexOf(PUBLIC_END, start + PUBLIC_BEGIN.length)
    if (end < 0) break // no END after this BEGIN: none after any later one either
    blocks.push(text.slice(start, end + PUBLIC_END.length))
    from = end + PUBLIC_END.length
  }
  return blocks.length ? blocks : null
}

/** Every key in a text with one or more armored public key blocks (one
 * armor block may hold several keys; openpgp reads one block per call). */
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
      // One damaged entry in the stored keyring must not hide the others.
      if (!lenient) throw e
    }
  }
  return keys
}

function readPublicKeys() {
  if (!fs.existsSync(PGP_PUBLIC_FILE)) return Promise.resolve([])
  return readArmoredKeys(fs.readFileSync(PGP_PUBLIC_FILE, 'utf-8'), { lenient: true }).catch(() => [])
}

// RFC 3156 decrypted payload is a MIME entity; an inline message is just text.
function looksLikeMime(s) {
  return /^(?:[\w-]+:[^\r\n]*\r?\n(?:[ \t][^\r\n]*\r?\n)*)*content-type:/i.test(s.trimStart())
}

/** One signature's outcome: true (good), false (bad), null (unknown key). */
async function signatureStatus(signatures) {
  let verified = null
  let signer = null
  for (const s of signatures || []) {
    signer = signer || (s.keyID && s.keyID.toHex && s.keyID.toHex()) || null
    try {
      await s.verified
      return { verified: true, signer: (s.keyID && s.keyID.toHex && s.keyID.toHex()) || signer }
    } catch (e) {
      if (!/could not find signing key/i.test(String(e && e.message))) verified = false
    }
  }
  return { verified, signer }
}

/**
 * Decrypt a message. `input` is either a string that contains an armored
 * PGP MESSAGE (an inline body, or a raw source) or a payload from
 * findPgpPayload. Returns null when there is nothing to decrypt; otherwise
 *   { encrypted: true, decrypted: true, text, html, attachments, parts, signed, verified, signer }
 *   { encrypted: true, decrypted: false, armored, error }   error: 'pgp_locked'
 *     (protected key, not unlocked) | 'pgp_no_key' | a decryption error.
 * `parts` holds the decrypted attachment bytes (index-aligned with
 * `attachments`); routes must never serialize it.
 */
export async function processPgp(input, acct) {
  let payload = input
  if (typeof input === 'string') {
    if (!input || !PGP_ARMOR_RE.test(input)) return null
    const armoredAny = input.match(PGP_ARMOR_RE)[0]
    if (/BEGIN PGP (?:PUBLIC|PRIVATE) KEY/.test(armoredAny)) return { encrypted: false, isKey: true, armored: armoredAny }
    const m = input.match(ARMORED_MESSAGE_RE)
    if (!m) {
      const cs = input.match(CLEARSIGNED_RE)
      if (!cs) return null
      try {
        const msg = await openpgp.readCleartextMessage({ cleartextMessage: cs[0] })
        const res = await openpgp.verify({ message: msg, verificationKeys: await verificationKeys() })
        return { encrypted: false, signed: true, ...await signatureStatus(res.signatures) }
      } catch { return { encrypted: false, signed: true, verified: false, signer: null } }
    }
    payload = { armored: m[0], mime: undefined, hide: [], text: input }
  }
  if (payload && payload.signed) return verifyDetached(payload.signed)
  if (!payload || !payload.armored) return null
  const armored = payload.armored
  try {
    // The keys of the account the message belongs to (no other account's),
    // and of those the ones it is encrypted to.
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
    // Some mailers nest encryption (the plaintext is itself an armored PGP
    // message), so decrypt layer by layer up to MAX_PGP_NESTING. If an inner
    // layer fails (e.g. not encrypted to us), keep the last successfully
    // decrypted plaintext.
    let current = armored
    let signatures = null
    let plain = ''
    for (let depth = 0; depth <= MAX_PGP_NESTING; depth++) {
      let data
      if (depth === 0 && viaGnupg) {
        // gpg did the outer layer; inner layers (if any) as usual.
        plain = viaGnupg.data.toString('utf-8')
        const inner = plain.match(ARMORED_MESSAGE_RE)?.[0]
        if (inner && innerKeys.length) { current = inner; continue }
        break
      }
      try {
        const msg = depth === 0 ? outer : await openpgp.readMessage({ armoredMessage: current })
        const res = await openpgp.decrypt({ message: msg, decryptionKeys: depth === 0 ? found.keys : innerKeys, verificationKeys: await verificationKeys(), expectSigned: false, config: { maxDecompressedMessageSize: MAX_DECRYPTED_BYTES } })
        data = res.data
        if (depth === 0) signatures = res.signatures
      } catch (err) {
        if (depth === 0) throw err
        break
      }
      plain = typeof data === 'string' ? data : new TextDecoder().decode(data)
      const inner = plain.match(ARMORED_MESSAGE_RE)?.[0]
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
      // Inline: put the plaintext where the armored block was.
      const around = payload.text || armored
      text = around.replace(armored, plain.trimEnd())
    }
    if (viaGnupg) {
      return { encrypted: true, decrypted: true, text, html, attachments, parts, signed: viaGnupg.signed, verified: viaGnupg.verified, signer: viaGnupg.signer, via: 'gnupg' }
    }
    const { verified, signer } = await signatureStatus(signatures)
    return { encrypted: true, decrypted: true, text, html, attachments, parts, signed: !!(signatures && signatures.length), verified, signer }
  } catch (err) {
    return { encrypted: true, decrypted: false, armored, error: err.message }
  }
}

const ARMORED_START = /^(?:\uFEFF)?\s*-----BEGIN PGP MESSAGE-----/

/**
 * Decrypt an encrypted file (an attachment that isEncryptedFile accepts) with
 * the key of `acct`, as bytes: a PDF must not go through a UTF-8 round trip.
 * Nested armored layers are peeled like in processPgp. Returns
 *   { decrypted: true, data: Buffer, filename, signed, verified, signer }
 *     (filename: the literal packet's name, '' when the sender's tool set
 *     none; verified: true / false / null for a signer whose key is unknown)
 *   { decrypted: false, error: 'pgp_locked' | 'pgp_no_key' | 'pgp_wrong_key' | 'pgp_decrypt_failed', keyIds? }
 */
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
            return { decrypted: true, data: r.data, filename: r.filename, signed: r.signed, verified: r.verified, signer: r.signer, via: 'gnupg' }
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
      // The signature of the outermost layer, as for a mail (processPgp).
      if (depth === 0) signatures = res.signatures || []
    } catch (err) {
      if (depth === 0) return { decrypted: false, error: 'pgp_decrypt_failed' }
      break
    }
  }
  const { verified, signer } = await signatureStatus(signatures)
  return { decrypted: true, data: bytes, filename, signed: signatures.length > 0, verified, signer }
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
// The extension added to a name that has none, per sniffed type.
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

/**
 * Name and type of a decrypted file. The name is the attachment's without
 * .asc/.gpg/.pgp ("decrypted" when nothing is left). The type comes from that
 * name's extension, else from the literal packet's name, else from the bytes;
 * a name without an extension then gets one for the sniffed type. A PGP/MIME
 * entity (an encrypted.asc) is turned into its text, as text/plain, and its
 * attachments are `parts` ({ filename, contentType, content }).
 * Returns { filename, contentType, data, parts }.
 */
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
