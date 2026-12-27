import fs from 'node:fs'
import { cleanAliases, cleanCatchAll, cleanColor } from './sender.js'
import path from 'node:path'
import crypto from 'node:crypto'
import { resolveDataDir } from './dataDir.js'
import { loadToken, allowedOrigins } from './token.js'
import { readJsonFile, removeStaleTempFiles, writeFileAtomic } from './jsonFile.js'
import { createSecrets, isSealed } from './secrets.js'

export { resolveDataDir }

export const DATA_DIR = resolveDataDir()
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
export const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json')
export const LEGACY_ACCOUNT_FILE = path.join(DATA_DIR, 'account.json')
export const SCHEDULED_FILE = path.join(DATA_DIR, 'scheduled.json')
export const RULES_FILE = path.join(DATA_DIR, 'rules.json')
export const RULE_CURSORS_FILE = path.join(DATA_DIR, 'rule-cursors.json')
export const SNOOZED_FILE = path.join(DATA_DIR, 'snoozed.json')
export const SUBSCRIPTIONS_FILE = path.join(DATA_DIR, 'subscriptions.json')
export const UI_STATE_FILE = path.join(DATA_DIR, 'ui-state.json')

export const API_TOKEN = loadToken({ dataDir: DATA_DIR })
export const TOKEN_FROM_ENV = !!process.env.LEOPOSTA_TOKEN
export const ALLOWED_ORIGINS = allowedOrigins()

import { createCache } from './davcache.js'

export const state = {
  accounts: [],
  scheduledMessages: [],
  rules: [],
  ruleCursors: {},
  snoozed: [],
  subscriptions: [],
  davCache: createCache(500)
}

export function invalidateAccountDavCache(acctId) {
  state.davCache.invalidatePrefix(`contacts|${acctId}|`)
  state.davCache.invalidate(`books|${acctId}`)
  state.davCache.invalidatePrefix(`events|${acctId}|`)
}

const SECRET_FIELDS = ['imapPass', 'smtpPass', 'davPass']
const secrets = createSecrets({ dataDir: DATA_DIR })
const lockedValues = new Map()
const secretContext = (acct, field) => `${acct.id || acct.email}:${field}`
const lockedKey = (acct, field) => `${String(acct.email).toLowerCase()}:${secretContext(acct, field)}`

export const isMailLocked = (acct) => acct.imapPass === undefined && lockedValues.has(lockedKey(acct, 'imapPass'))

export const lockedPasswords = () =>
  state.accounts.filter((a) => SECRET_FIELDS.some((f) => a[f] === undefined && lockedValues.has(lockedKey(a, f)))).map((a) => a.email)

function unsealAccounts(accounts) {
  let hadPlain = false
  const opened = accounts.map((stored) => {
    const acct = { ...stored }
    for (const field of SECRET_FIELDS) {
      if (isSealed(acct[field])) {
        const plain = secrets.open(acct[field], secretContext(acct, field))
        if (plain === undefined) {
          lockedValues.set(lockedKey(acct, field), acct[field])
          delete acct[field]
        } else {
          acct[field] = plain
        }
      } else if (acct[field]) {
        hadPlain = true
      }
    }
    return acct
  })
  return { opened, hadPlain }
}

function sealAccount(acct) {
  const sealed = { ...acct }
  for (const field of SECRET_FIELDS) {
    const locked = lockedKey(acct, field)
    if (sealed[field] === undefined) {
      if (lockedValues.has(locked)) sealed[field] = lockedValues.get(locked)
      continue
    }
    lockedValues.delete(locked)
    if (sealed[field]) sealed[field] = secrets.seal(sealed[field], secretContext(acct, field))
  }
  return sealed
}

export const damagedFiles = []
export const noteAside = ({ label, aside }) => { damagedFiles.push({ name: label, movedTo: aside, at: new Date().toISOString() }) }

const isListOfObjects = (v) => Array.isArray(v) && v.every(x => x && typeof x === 'object' && !Array.isArray(x))
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

removeStaleTempFiles(DATA_DIR, ['secret.key', 'accounts.json', 'scheduled.json', 'rules.json', 'rule-cursors.json', 'ui-state.json', 'snoozed.json', 'subscriptions.json', 'sends.json'])

const hadAccountsFile = fs.existsSync(ACCOUNTS_FILE)
const savedAccounts = readJsonFile(ACCOUNTS_FILE, { isValid: isListOfObjects, label: 'accounts.json', onAside: noteAside })
if (savedAccounts !== undefined) {
  const { opened, hadPlain } = unsealAccounts(savedAccounts)
  state.accounts = opened
  if (hadPlain) sealStoredPasswords()
  state.accounts = withEnvOverrides(state.accounts)
} else if (!hadAccountsFile) {
  const legacy = readJsonFile(LEGACY_ACCOUNT_FILE, { isValid: isObject, label: 'account.json', onAside: noteAside })
  if (legacy !== undefined) {
    state.accounts = unsealAccounts([{ ...legacy, id: legacy.id || 'acct-legacy' }]).opened
    if (sealStoredPasswords()) { try { fs.unlinkSync(LEGACY_ACCOUNT_FILE) } catch {} }
    state.accounts = withEnvOverrides(state.accounts)
  }
}
state.scheduledMessages = readJsonFile(SCHEDULED_FILE, { fallback: [], isValid: isListOfObjects, label: 'scheduled.json', onAside: noteAside })
state.snoozed = readJsonFile(SNOOZED_FILE, { fallback: [], isValid: isListOfObjects, label: 'snoozed.json', onAside: noteAside })
state.subscriptions = readJsonFile(SUBSCRIPTIONS_FILE, { fallback: [], isValid: isListOfObjects, label: 'subscriptions.json', onAside: noteAside })
state.rules = readJsonFile(RULES_FILE, { fallback: [], isValid: Array.isArray, label: 'rules.json', onAside: noteAside })
if (fs.existsSync(RULE_CURSORS_FILE)) {
  try {
    const cursors = JSON.parse(fs.readFileSync(RULE_CURSORS_FILE, 'utf-8'))
    state.ruleCursors = isObject(cursors) ? cursors : {}
  } catch { state.ruleCursors = {} }
}

function readUiState() {
  try {
    const v = JSON.parse(fs.readFileSync(UI_STATE_FILE, 'utf-8'))
    return isObject(v) ? v : {}
  } catch { return {} }
}
function writeUiState(patch) {
  writeFileAtomic(UI_STATE_FILE, JSON.stringify({ ...readUiState(), ...patch }, null, 2), { mode: 0o600 })
}

export function getRememberedAccount() {
  const v = readUiState().activeAccount
  return typeof v === 'string' && v ? v : null
}
export function setRememberedAccount(email) {
  writeUiState({ activeAccount: email })
}

export function getSetting(name) {
  const v = readUiState()[name]
  return v === undefined ? null : v
}
export function setSetting(name, value) {
  writeUiState({ [name]: value })
}

export function getAccount(email) {
  if (!email || !state.accounts.length) return null
  return state.accounts.find(a => (a.email || '').toLowerCase() === String(email).toLowerCase()) || null
}

export function getActiveAccount() {
  return state.accounts[0] || null
}

export function decodeAccountHeader(value) {
  const text = String(value)
  if (!text.startsWith('u8:')) return text
  try {
    return decodeURIComponent(text.slice(3))
  } catch {
    return null
  }
}

export function resolveAccount(req) {
  const header = req && req.headers && req.headers['x-account']
  if (header) {
    return getAccount(decodeAccountHeader(header))
  }
  const query = req && req.query && req.query.account
  if (query) return typeof query === 'string' ? getAccount(query) : null
  return getActiveAccount()
}

function stripEnvPasswordsBeforePersist(accounts) {
  return accounts.map((a, i) => {
    const cp = { ...a }
    if (i === 0) {
      if (process.env.LEOPOSTA_IMAP_PASS) delete cp.imapPass
      if (process.env.LEOPOSTA_SMTP_PASS) delete cp.smtpPass
    }
    return cp
  })
}

function withEnvOverrides(accounts) {
  return accounts.map((a, i) => {
    if (i !== 0) return a
    const out = { ...a }
    if (process.env.LEOPOSTA_IMAP_PASS) out.imapPass = process.env.LEOPOSTA_IMAP_PASS
    if (process.env.LEOPOSTA_SMTP_PASS) out.smtpPass = process.env.LEOPOSTA_SMTP_PASS
    return out
  })
}

function writeAccounts(accounts) {
  writeFileAtomic(ACCOUNTS_FILE, JSON.stringify(accounts.map(sealAccount), null, 2), { mode: 0o600 })
}

function sealStoredPasswords() {
  try {
    writeAccounts(state.accounts)
    return true
  } catch (err) {
    console.error(`Stored passwords could not be encrypted, they stay as they are: ${err.message}`)
    return false
  }
}

export function saveAccounts() {
  writeAccounts(stripEnvPasswordsBeforePersist(state.accounts))
}

export function saveRules() {
  writeFileAtomic(RULES_FILE, JSON.stringify(state.rules, null, 2), { mode: 0o600 })
}

export function saveRuleCursors() {
  writeFileAtomic(RULE_CURSORS_FILE, JSON.stringify(state.ruleCursors, null, 2), { mode: 0o600 })
}

export function saveSnoozed() {
  writeFileAtomic(SNOOZED_FILE, JSON.stringify(state.snoozed, null, 2), { mode: 0o600 })
}

export function saveSubscriptions(next) {
  writeFileAtomic(SUBSCRIPTIONS_FILE, JSON.stringify(next, null, 2), { mode: 0o600 })
  state.subscriptions = next
}

export function saveScheduled(next = state.scheduledMessages) {
  writeFileAtomic(SCHEDULED_FILE, JSON.stringify(next, null, 2), { mode: 0o600 })
  state.scheduledMessages = next
}

export function accountPayloadFrom(body) {
  return {
    email: body.email,
    name: body.name || body.email,
    imapHost: body.imapHost,
    imapPort: Number(body.imapPort) || 993,
    imapTls: body.imapTls !== false,
    imapUser: body.imapUser,
    imapPass: body.imapPass,
    smtpHost: body.smtpHost,
    smtpPort: Number(body.smtpPort) || 465,
    smtpTls: body.smtpTls !== false,
    smtpUser: body.smtpUser,
    smtpPass: body.smtpPass,
    signature: body.signature || { enabled: false, text: '', position: 'standard' },
    aliases: cleanAliases(body.aliases),
    catchAll: cleanCatchAll(body.catchAll) || undefined,
    color: cleanColor(body.color) || undefined,
    davUrl: body.davUrl || undefined,
    davUser: body.davUser || undefined,
    davPass: body.davPass || undefined,
    davPlainOk: typeof body.davPlainOk === 'string' && body.davPlainOk ? body.davPlainOk : undefined
  }
}

export function addAccount(body) {
  const acct = {
    id: body.id && !state.accounts.some((a) => a.id === body.id) ? body.id : `acct-${crypto.randomUUID().slice(0, 8)}`,
    ...accountPayloadFrom(body)
  }
  state.accounts.push(acct)
  saveAccounts()
  state.accounts[state.accounts.length - 1] = withEnvOverrides(state.accounts).pop()
  return state.accounts[state.accounts.length - 1]
}

export function mergeAccount(cur, body) {
  const fresh = accountPayloadFrom({ ...cur, ...body })
  const keep = (k) => (body[k] !== undefined && body[k] !== null ? body[k] : cur[k])
  const merged = {
    ...cur,
    ...fresh,
    id: cur.id,
    imapPass: keep('imapPass'),
    smtpPass: keep('smtpPass'),
    davUrl: keep('davUrl'),
    davUser: keep('davUser'),
    davPass: keep('davPass')
  }
  delete merged.email
  merged.email = cur.email
  return merged
}

export function updateAccount(email, body) {
  const idx = state.accounts.findIndex(a => (a.email || '').toLowerCase() === String(email).toLowerCase())
  if (idx === -1) return null
  const cur = state.accounts[idx]
  state.accounts[idx] = mergeAccount(cur, body)
  saveAccounts()
  state.accounts[idx] = withEnvOverrides(state.accounts)[idx]
  invalidateAccountDavCache(cur.id)
  return state.accounts[idx]
}

export function removeAccount(email) {
  const before = state.accounts.length
  const gone = state.accounts.filter((a) => (a.email || '').toLowerCase() === String(email).toLowerCase())
  state.accounts = state.accounts.filter((a) => (a.email || '').toLowerCase() !== String(email).toLowerCase())
  if (state.accounts.length !== before) saveAccounts()
  for (const a of gone) {
    invalidateAccountDavCache(a.id)
    for (const field of SECRET_FIELDS) lockedValues.delete(lockedKey(a, field))
  }
  return state.accounts.length !== before
}
