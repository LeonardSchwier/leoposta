import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { readJsonFile, removeStaleTempFiles, writeFileAtomic } from './jsonFile.js'

const __filename = fileURLToPath(import.meta.url)
const SERVER_DIR = path.dirname(path.dirname(__filename))

const LEGACY_STATE_FILES = ['accounts.json', 'account.json', 'scheduled.json', 'rules.json', 'pgp_private.asc', 'pgp_publics.asc']

/**
 * Where accounts, rules, scheduled mail and PGP keys live.
 * LEOPOSTA_DATA_DIR wins (desktop app, container). Otherwise the per-user
 * data dir ($XDG_DATA_HOME/leoposta, ~/.local/share/leoposta) — never the
 * install/checkout directory, which an update replaces and a `git add -A`
 * could pick up. A checkout that already keeps its state in server/ (how
 * older versions stored it) keeps using it, so nothing is lost.
 */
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
// Per account: the highest INBOX UID the rules have already seen (lib/rules.js).
export const RULE_CURSORS_FILE = path.join(DATA_DIR, 'rule-cursors.json')
// The account the user last chose in the UI. Kept here (not only in the
// page's localStorage) because the desktop shell serves the app on a new
// random port per launch, i.e. a new origin with an empty localStorage.
export const UI_STATE_FILE = path.join(DATA_DIR, 'ui-state.json')
export const DEV_TOKEN_FILE = path.join(SERVER_DIR, '.dev-token')

// Read the shared local dev token (server/.dev-token) if present. Created once
// per machine (see scripts/dev-token.js) and shared with the Vite build so the
// backend and frontend agree on the token without extra env wiring.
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

// Token priority: LEOPOSTA_TOKEN env → server/.dev-token file → generate and
// persist a new one (shared with the Vite build so frontend + backend agree).
const fileToken = readDevTokenFile()
export const API_TOKEN = process.env.LEOPOSTA_TOKEN
  || fileToken
  || writeDevTokenFile(crypto.randomBytes(32).toString('hex'))
export const TOKEN_FROM_ENV = !!process.env.LEOPOSTA_TOKEN
// Only this server's own origins by default. The Vite dev server on :3000
// proxies /api and rewrites Origin to this one (vite.config.ts), so any other
// page that happens to be served on :3000 is not trusted with the API.
const OWN_PORT = process.env.PORT || '3001'
export const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS
  || `http://localhost:${OWN_PORT},http://127.0.0.1:${OWN_PORT}`)
  .split(',').map(s => s.trim()).filter(Boolean)

// Server-side DAV response cache shared by every route module and the tests.
import { createCache } from './davcache.js'

// Mutable shared state — every route module reads/writes through this.
export const state = {
  accounts: [],
  scheduledMessages: [],
  rules: [],
  ruleCursors: {},
  davCache: createCache(500)
}

// Drop every cached DAV read for one account (contacts, calendar list, events).
export function invalidateAccountDavCache(acctId) {
  state.davCache.invalidatePrefix(`contacts|${acctId}|`)
  state.davCache.invalidate(`books|${acctId}`)
  state.davCache.invalidatePrefix(`events|${acctId}|`)
}

// A state file the server cannot use (cut short by a crash, not JSON, the wrong
// shape) is moved aside as <name>.corrupt-<time> and the server starts without
// it, instead of failing to start until someone deletes the file by hand.
/** The state files set aside at this start: { name, movedTo, at }. The
 * desktop app shows no server log, so GET /api/status hands this list to the
 * app, which tells the user (the setup screen alone would not say why the
 * accounts are gone). Names and paths only, never content. */
export const damagedFiles = []
const noteAside = ({ label, aside }) => { damagedFiles.push({ name: label, movedTo: aside, at: new Date().toISOString() }) }

const isListOfObjects = (v) => Array.isArray(v) && v.every(x => x && typeof x === 'object' && !Array.isArray(x))
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

// Temp files of a save that a killed process never finished.
removeStaleTempFiles(DATA_DIR, ['accounts.json', 'scheduled.json', 'rules.json', 'rule-cursors.json', 'ui-state.json'])

// Load accounts: prefer accounts.json; fall back to legacy account.json, but only when there is
// no accounts.json at all (one that was set aside as damaged must not bring an old account back).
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
// Rules: any list. The engine skips an entry that is not a rule (lib/rules.js: a hand-edited
// file must not take the message list down), so one stray entry must not set the file aside.
state.rules = readJsonFile(RULES_FILE, { fallback: [], isValid: Array.isArray, label: 'rules.json', onAside: noteAside })
if (fs.existsSync(RULE_CURSORS_FILE)) {
  // Re-derivable and tiny: a bad file is dropped, not set aside. Only an object will do.
  try {
    const cursors = JSON.parse(fs.readFileSync(RULE_CURSORS_FILE, 'utf-8'))
    state.ruleCursors = isObject(cursors) ? cursors : {}
  } catch { state.ruleCursors = {} }
}

// ui-state.json: small settings of the app (the remembered account, whether
// GnuPG's keys may be used). Each write keeps the other settings.
function readUiState() {
  try {
    const v = JSON.parse(fs.readFileSync(UI_STATE_FILE, 'utf-8'))
    return isObject(v) ? v : {}
  } catch { return {} }
}
function writeUiState(patch) {
  writeFileAtomic(UI_STATE_FILE, JSON.stringify({ ...readUiState(), ...patch }, null, 2), { mode: 0o600 })
}

/** The remembered active account's email, or null (none / unreadable file). */
export function getRememberedAccount() {
  const v = readUiState().activeAccount
  return typeof v === 'string' && v ? v : null
}
export function setRememberedAccount(email) {
  writeUiState({ activeAccount: email })
}

/** A setting of the app (`useGnupg`: true, false, or null when not asked yet). */
export function getSetting(name) {
  const v = readUiState()[name]
  return v === undefined ? null : v
}
export function setSetting(name, value) {
  writeUiState({ [name]: value })
}

// ── Accessors ────────────────────────────────────────────────────────────────
export function getAccount(email) {
  if (!email || !state.accounts.length) return null
  return state.accounts.find(a => (a.email || '').toLowerCase() === String(email).toLowerCase()) || null
}

export function getActiveAccount() {
  return state.accounts[0] || null
}

/**
 * The address named by an `x-account` header value. A header cannot carry a
 * character above U+00FF, so the client sends such an address as
 * `u8:` + encodeURIComponent(address) (src/lib/accountHeader.ts). Any other value
 * is the address as written (older clients, curl, the test suites): a `%` is legal
 * in a local part, so only the prefix triggers decoding. A malformed escape is
 * `null` (no account), never an exception.
 */
export function decodeAccountHeader(value) {
  const text = String(value)
  if (!text.startsWith('u8:')) return text
  try {
    return decodeURIComponent(text.slice(3))
  } catch {
    return null
  }
}

/**
 * Resolve the account for an HTTP request.
 * x-account header (an email address, see decodeAccountHeader) wins; then the ?account= query param
 * (used by SSE, which can't set custom headers); otherwise the first account. A header or
 * query value that names no account gives null, not the first account.
 * Returns null if no account is configured.
 */
export function resolveAccount(req) {
  const header = req && req.headers && req.headers['x-account']
  if (header) {
    // Present but unknown or damaged: no account, never accounts[0] (that would
    // send as another address).
    return getAccount(decodeAccountHeader(header))
  }
  const query = req && req.query && req.query.account
  // Like the header: an address that is named but unknown (an account removed while
  // the page was open) is no account, never the first one.
  if (query) return typeof query === 'string' ? getAccount(query) : null
  return getActiveAccount()
}

// ── Save helpers ─────────────────────────────────────────────────────────────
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

// ── Payload builder ──────────────────────────────────────────────────────────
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
    davPass: body.davPass || undefined
  }
}

// ── Account CRUD (persistence helpers used by routes) ────────────────────────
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

/**
 * The account `cur` would become after applying `body` (no side effects).
 * accountPayloadFrom always returns every field (defaulting/undefined-ing
 * whatever body doesn't set), so running it on `body` alone would turn any
 * partial update (e.g. GOA import sending only davUrl/davUser/davPass) into
 * one that blanks every other field. It runs on `cur` overlaid with `body`
 * instead: an omitted field keeps its value; a field present in body
 * (including '' / false, to clear it) changes. A password only changes when
 * body carries one (never inherited from the first-slot env override).
 */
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
  // New DAV URL or credentials: cached address books/events are someone
  // else's now.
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
