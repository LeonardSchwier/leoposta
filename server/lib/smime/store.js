import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR, damagedFiles, state } from '../state.js'
import { accountFileId } from '../pgp.js'
import { readJsonFile, removeStaleTempFiles, writeFileAtomic } from '../jsonFile.js'
import { normalAddress } from './address.js'
import { SmimeError } from './errors.js'
import { runJob } from './jobs.js'

export const SMIME_DIR = path.join(DATA_DIR, 'smime-keys')
const PEOPLE_FILE = path.join(DATA_DIR, 'smime-recipients.json')
const AUTHORITIES_FILE = path.join(DATA_DIR, 'smime-authorities.json')
const REVOCATIONS_FILE = path.join(DATA_DIR, 'smime-revocations.json')
const KEY_TTL_MS = 15 * 60 * 1000
const MAX_PEOPLE = 5000
const MAX_PER_ADDRESS = 3
const MAX_AUTHORITIES = 50
const MAX_OWN = 40
const unlocked = new Map()

removeStaleTempFiles(DATA_DIR, [PEOPLE_FILE, AUTHORITIES_FILE, REVOCATIONS_FILE].map((file) => path.basename(file)))
try {
  removeStaleTempFiles(SMIME_DIR, fs.readdirSync(SMIME_DIR).map((n) => /^(.+\.json)\.\d+\.tmp$/.exec(n)?.[1]).filter(Boolean))
} catch { }

const isText = (v) => typeof v === 'string'
const isEntry = (e) => !!e && isText(e.fingerprint) && isText(e.certificate) && isText(e.notBefore) && isText(e.notAfter)
const isOwn = (e) => isEntry(e) && isText(e.key) && Array.isArray(e.chain) && Array.isArray(e.addresses)
const isPerson = (e) => isEntry(e) && isText(e.address) && Array.isArray(e.chain)

function readList(file, valid) {
  return readJsonFile(file, {
    fallback: [],
    isValid: (v) => Array.isArray(v) && v.every(valid),
    onAside: ({ label, aside }) => { damagedFiles.push({ name: label, movedTo: aside, at: new Date().toISOString() }) }
  })
}

function writeList(file, list) {
  if (!list.length) { fs.rmSync(file, { force: true }); return }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileAtomic(file, JSON.stringify(list, null, 2), { mode: 0o600 })
}

const ownFile = (acct) => path.join(SMIME_DIR, `${accountFileId(acct)}.json`)
export const ownCertificates = (acct) => (acct ? readList(ownFile(acct), isOwn) : [])
export const people = () => readList(PEOPLE_FILE, isPerson)
const authorityList = () => readList(AUTHORITIES_FILE, isEntry)
export const authorities = () => authorityList().map((a) => a.certificate)
export const revocations = () => readList(REVOCATIONS_FILE, (e) => !!e && isText(e.fingerprint) && isText(e.certificate) &&
  isText(e.issuer) && isText(e.list) && isText(e.number) && /^\d{1,49}$/.test(e.number) && Number.isFinite(e.updated) && Number.isFinite(e.expires))

function unlockedKey(fingerprint) {
  const held = unlocked.get(fingerprint)
  if (!held) return null
  if (Date.now() > held.expiresAt) { unlocked.delete(fingerprint); return null }
  return held.key
}

const hold = (fingerprint, key) => unlocked.set(fingerprint, { key, expiresAt: Date.now() + KEY_TTL_MS })

function usedKey(fingerprint) {
  const key = unlockedKey(fingerprint)
  if (key) hold(fingerprint, key)
  return key
}

export function keepUnlocked(acct, certificate) {
  const entry = ownCertificates(acct).find((e) => e.certificate === certificate)
  if (entry) usedKey(entry.fingerprint)
}

export const withKeys = (acct) => ownCertificates(acct).map(({ fingerprint, certificate }) => ({ certificate, key: unlockedKey(fingerprint) }))
export const keyOf = (entry) => usedKey(entry.fingerprint)

export const isCurrent = (entry, now = Date.now()) => Date.parse(entry.notBefore) <= now && now <= Date.parse(entry.notAfter)

export function certificateFor(acct, purpose) {
  const address = normalAddress(acct.email)
  return ownCertificates(acct)
    .filter((e) => e[purpose] === true && isCurrent(e) && e.addresses.includes(address))
    .sort((a, b) => Date.parse(b.notBefore) - Date.parse(a.notBefore))[0] || null
}

const publicPart = ({ fingerprint, subject, issuer, addresses, notBefore, notAfter, canSign, canEncrypt }) =>
  ({ fingerprint, subject, issuer, addresses, notBefore, notAfter, canSign, canEncrypt })

export function smimeState(acct) {
  const own = ownCertificates(acct)
  const signing = acct ? certificateFor(acct, 'canSign') : null
  const encryption = acct ? certificateFor(acct, 'canEncrypt') : null
  return {
    account: acct?.email || null,
    hasCertificate: own.length > 0,
    canSign: !!signing,
    canEncrypt: !!encryption,
    unlocked: !!signing && !!unlockedKey(signing.fingerprint),
    certificates: own.map((e) => ({ ...publicPart(e), expired: !isCurrent(e), unlocked: !!unlockedKey(e.fingerprint) }))
  }
}

export async function importOwn(acct, { file, password, passphrase }) {
  const found = await runJob('importPkcs12', { file, password, passphrase })
  if (!state.accounts.some((a) => accountFileId(a) === accountFileId(acct))) throw new SmimeError('smime_account_gone')
  const kept = ownCertificates(acct).filter((e) => !found.some((f) => f.fingerprint === e.fingerprint))
  if (kept.length + found.length > MAX_OWN) throw new SmimeError('smime_bad_file', 'This account already has too many certificates. Remove old ones first')
  writeList(ownFile(acct), [...found, ...kept])
  for (const f of found) unlocked.delete(f.fingerprint)
  return smimeState(acct)
}

export async function unlockOwn(acct, passphrase) {
  const own = ownCertificates(acct)
  if (typeof passphrase !== 'string' || !passphrase || passphrase.length > 1024) throw new SmimeError('bad_passphrase')
  const locked = own.filter((e) => !unlockedKey(e.fingerprint))
  const asked = locked.length ? locked : own
  const keys = await runJob('unlock', { keys: asked.map((e) => e.key), passphrase })
  const kept = new Set(ownCertificates(acct).map((e) => e.fingerprint))
  if (!asked.some((e) => kept.has(e.fingerprint))) throw new SmimeError('smime_no_certificate')
  let opened = 0
  for (const [i, key] of keys.entries()) {
    if (key && kept.has(asked[i].fingerprint)) { hold(asked[i].fingerprint, key); opened++ }
  }
  if (!opened) throw new SmimeError('bad_passphrase')
}

export function lockOwn(acct) {
  for (const e of ownCertificates(acct)) unlocked.delete(e.fingerprint)
}

function forgetUnused(fingerprints) {
  const used = new Set(state.accounts.flatMap((a) => ownCertificates(a).map((e) => e.fingerprint)))
  for (const f of fingerprints) if (!used.has(f)) unlocked.delete(f)
}

export function removeOwn(acct, fingerprint) {
  const own = ownCertificates(acct)
  const left = own.filter((e) => e.fingerprint !== fingerprint)
  if (left.length === own.length) return false
  writeList(ownFile(acct), left)
  forgetUnused([fingerprint])
  return true
}

export function removeAccountCertificates(acct) {
  const gone = ownCertificates(acct).map((e) => e.fingerprint)
  fs.rmSync(ownFile(acct), { force: true })
  forgetUnused(gone)
}

export function certificateChange(address, fingerprint) {
  const known = people().filter((p) => p.address === address)
  const mine = known.find((p) => p.fingerprint === fingerprint)
  if (mine) return mine.changed || null
  return known.length ? { issuer: known[0].issuer, notAfter: known[0].notAfter } : null
}

export function rememberPerson(address, { signer, certificate, chain }) {
  if (!signer.canEncrypt) return
  const known = people()
  if (known.some((p) => p.address === address && p.fingerprint === signer.fingerprint)) return
  const before = certificateChange(address, signer.fingerprint)
  const entry = { address, ...publicPart(signer), certificate, chain, learnedAt: new Date().toISOString(), ...(before ? { changed: before } : {}) }
  const same = [entry, ...known.filter((p) => p.address === address)]
    .sort((a, b) => Date.parse(b.notBefore) - Date.parse(a.notBefore))
    .slice(0, MAX_PER_ADDRESS)
  writeList(PEOPLE_FILE, [...same, ...known.filter((p) => p.address !== address)].slice(0, MAX_PEOPLE))
}

export const listPeople = () => people().map((p) => ({ address: p.address, ...publicPart(p), expired: !isCurrent(p), learnedAt: p.learnedAt, ...(p.changed ? { changed: p.changed } : {}) }))

export function removePerson(address, fingerprint) {
  const known = people()
  const left = known.filter((p) => !(p.address === address && p.fingerprint === fingerprint))
  if (left.length === known.length) return false
  writeList(PEOPLE_FILE, left)
  return true
}

const authorityPart = ({ fingerprint, subject, notBefore, notAfter }) => ({ fingerprint, subject, notBefore, notAfter })
export const listAuthorities = () => authorityList().map(authorityPart)

export async function addAuthority(file, confirmedFingerprint) {
  const read = await runJob('readAuthority', { file })
  const confirmed = confirmedFingerprint !== undefined
  if (confirmed && confirmedFingerprint !== read.fingerprint) throw new SmimeError('smime_other_authority')
  if (confirmed) {
    const known = authorityList().filter((a) => a.fingerprint !== read.fingerprint)
    if (known.length >= MAX_AUTHORITIES) throw new SmimeError('smime_bad_authority', 'Too many certificate authorities. Remove some first')
    writeList(AUTHORITIES_FILE, [...known, read])
  }
  return { trusted: confirmed, authority: authorityPart(read) }
}

export function removeAuthority(fingerprint) {
  const known = authorityList()
  const left = known.filter((a) => a.fingerprint !== fingerprint)
  if (left.length === known.length) return false
  writeList(AUTHORITIES_FILE, left)
  return true
}

const publicList = ({ fingerprint, issuer, updated, expires, number }) => ({ fingerprint, issuer, updated, expires, number })
export const listRevocations = () => revocations().map(publicList)

export async function addRevocationList(file, issuer) {
  const entry = await runJob('readRevocationList', { file, issuer, authorities: authorities(), now: Date.now() })
  const current = revocations()
  const prior = current.find((e) => e.fingerprint === entry.fingerprint)
  if (prior?.list === entry.list) return publicList(prior)
  if (prior && (entry.updated < prior.updated || BigInt(entry.number) <= BigInt(prior.number))) throw new SmimeError('smime_old_crl')
  const next = [...current.filter((e) => e !== prior), entry]
  if (next.length > MAX_AUTHORITIES || JSON.stringify(next).length > 4 * 1024 * 1024) {
    throw new SmimeError('smime_bad_crl', 'The local revocation list store is full. Remove unused lists first')
  }
  writeList(REVOCATIONS_FILE, next)
  return publicList(entry)
}

export function removeRevocationList(fingerprint) {
  const current = revocations()
  const left = current.filter((e) => e.fingerprint !== fingerprint)
  if (current.length === left.length) return false
  writeList(REVOCATIONS_FILE, left)
  return true
}
