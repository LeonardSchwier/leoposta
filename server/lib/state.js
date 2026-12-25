import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { readJsonFile, removeStaleTempFiles, writeFileAtomic } from './jsonFile.js'

const __filename = fileURLToPath(import.meta.url)
const SERVER_DIR = path.dirname(path.dirname(__filename))

const LEGACY_STATE_FILES = ['accounts.json', 'account.json', 'scheduled.json', 'rules.json', 'pgp_private.asc', 'pgp_publics.asc']

export function resolveDataDir({ env = process.env, serverDir = SERVER_DIR, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (env.LEOPOSTA_DATA_DIR) return path.resolve(env.LEOPOSTA_DATA_DIR)
  if (LEGACY_STATE_FILES.some(f => exists(path.join(serverDir, f)))) return serverDir
  const base = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share')
  return path.join(base, 'leoposta')
}

export const DATA_DIR = resolveDataDir()
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
export const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json')
export const LEGACY_ACCOUNT_FILE = path.join(DATA_DIR, 'account.json')
export const SCHEDULED_FILE = path.join(DATA_DIR, 'scheduled.json')
export const RULES_FILE = path.join(DATA_DIR, 'rules.json')
export const RULE_CURSORS_FILE = path.join(DATA_DIR, 'rule-cursors.json')
export const UI_STATE_FILE = path.join(DATA_DIR, 'ui-state.json')
export const DEV_TOKEN_FILE = path.join(SERVER_DIR, '.dev-token')

function readDevTokenFile() {
  try {
    const v = fs.readFileSync(DEV_TOKEN_FILE, 'utf-8').trim()
    return v.length ? v : ''
  } catch { return '' }
}
function writeDevTokenFile(token) {
  try {
    fs.writeFileSync(DEV_TOKEN_FILE, token, { mode: 0o600, flag: 'wx' })
    return token
  } catch (e) {
    if (e && e.code === 'EEXIST') {
      const existing = readDevTokenFile()
      if (existing.length) return existing
    }
    return token
  }
}

const fileToken = readDevTokenFile()
export const API_TOKEN = process.env.LEOPOSTA_TOKEN
  || fileToken
  || writeDevTokenFile(crypto.randomBytes(32).toString('hex'))
export const TOKEN_FROM_ENV = !!process.env.LEOPOSTA_TOKEN
const OWN_PORT = process.env.PORT || '3001'
export const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS
  || `http://localhost:${OWN_PORT},http://127.0.0.1:${OWN_PORT}`)
  .split(',').map(s => s.trim()).filter(Boolean)

import { createCache } from './davcache.js'

export const state = {
  accounts: [],
  scheduledMessages: [],
  rules: [],
  ruleCursors: {},
  davCache: createCache(500)
}

export function invalidateAccountDavCache(acctId) {
  state.davCache.invalidatePrefix(`contacts|${acctId}|`)
  state.davCache.invalidate(`books|${acctId}`)
  state.davCache.invalidatePrefix(`events|${acctId}|`)
}

export const damagedFiles = []
const noteAside = ({ label, aside }) => { damagedFiles.push({ name: label, movedTo: aside, at: new Date().toISOString() }) }

const isListOfObjects = (v) => Array.isArray(v) && v.every(x => x && typeof x === 'object' && !Array.isArray(x))
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

removeStaleTempFiles(DATA_DIR, ['accounts.json', 'scheduled.json', 'rules.json', 'rule-cursors.json', 'ui-state.json'])

const hadAccountsFile = fs.existsSync(ACCOUNTS_FILE)
const savedAccounts = readJsonFile(ACCOUNTS_FILE, { isValid: isListOfObjects, label: 'accounts.json', onAside: noteAside })
if (savedAccounts !== undefined) {
  state.accounts = savedAccounts
} else if (!hadAccountsFile) {
  const legacy = readJsonFile(LEGACY_ACCOUNT_FILE, { isValid: isObject, label: 'account.json', onAside: noteAside })
  if (legacy !== undefined) {
    state.accounts = [{ ...legacy, id: legacy.id || 'acct-legacy' }]
    saveAccounts()
    try { fs.unlinkSync(LEGACY_ACCOUNT_FILE) } catch {}
  }
}
state.scheduledMessages = readJsonFile(SCHEDULED_FILE, { fallback: [], isValid: isListOfObjects, label: 'scheduled.json', onAside: noteAside })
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

function restoreEnvPasswordsForRuntime(accounts) {
  return accounts.map((a, i) => {
    if (i !== 0) return a
    const out = { ...a }
    if (process.env.LEOPOSTA_IMAP_PASS) out.imapPass = process.env.LEOPOSTA_IMAP_PASS
    if (process.env.LEOPOSTA_SMTP_PASS) out.smtpPass = process.env.LEOPOSTA_SMTP_PASS
    return out
  })
}

export function saveAccounts() {
  writeFileAtomic(ACCOUNTS_FILE,
    JSON.stringify(stripEnvPasswordsBeforePersist(state.accounts), null, 2),
    { mode: 0o600 }
  )
}

export function saveRules() {
  writeFileAtomic(RULES_FILE, JSON.stringify(state.rules, null, 2), { mode: 0o600 })
}

export function saveRuleCursors() {
  writeFileAtomic(RULE_CURSORS_FILE, JSON.stringify(state.ruleCursors, null, 2), { mode: 0o600 })
}

export function saveScheduled() {
  writeFileAtomic(SCHEDULED_FILE, JSON.stringify(state.scheduledMessages, null, 2), { mode: 0o600 })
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
    davUrl: body.davUrl || undefined,
    davUser: body.davUser || undefined,
    davPass: body.davPass || undefined,
    davPlainOk: typeof body.davPlainOk === 'string' && body.davPlainOk ? body.davPlainOk : undefined
  }
}

export function addAccount(body) {
  const acct = {
    id: body.id || `acct-${crypto.randomUUID().slice(0, 8)}`,
    ...accountPayloadFrom(body)
  }
  state.accounts.push(acct)
  saveAccounts()
  state.accounts[state.accounts.length - 1] = restoreEnvPasswordsForRuntime(state.accounts).pop()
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
  state.accounts[idx] = restoreEnvPasswordsForRuntime(state.accounts)[idx]
  invalidateAccountDavCache(cur.id)
  return state.accounts[idx]
}

export function removeAccount(email) {
  const before = state.accounts.length
  const gone = state.accounts.filter((a) => (a.email || '').toLowerCase() === String(email).toLowerCase())
  state.accounts = state.accounts.filter((a) => (a.email || '').toLowerCase() !== String(email).toLowerCase())
  if (state.accounts.length !== before) saveAccounts()
  for (const a of gone) invalidateAccountDavCache(a.id)
  return state.accounts.length !== before
}
