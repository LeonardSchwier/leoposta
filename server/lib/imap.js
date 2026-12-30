import { ImapFlow } from 'imapflow'
import { isMailLocked, isSmtpLocked, LockedPassword } from './credentialLocks.js'
import { pause } from './timers.js'
import { composeMail, smtpTransport } from './mailBuild.js'
import { uidsWithMessageId } from './messageIdSearch.js'
import { sentFolder } from './sentFolder.js'

const pools = new Map()

export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '::1' || /^127(?:\.\d{1,3}){3}$/.test(h)
}

export function mustStartTls(secure, host) {
  return !secure && !isLoopbackHost(host)
}

function safeLogout(c) {
  const p = c && typeof c.logout === 'function' ? c.logout() : null
  if (p && typeof p.catch === 'function') p.catch(() => {})
}

export function createImapClient(acct, { qresync = false } = {}) {
  if (isMailLocked(acct)) throw new LockedPassword('IMAP')
  const isIP = /^[0-9.]+$/.test(acct.imapHost)
  const servername = isIP ? 'imap.example.com' : acct.imapHost
  const client = new ImapFlow({
    host: acct.imapHost,
    port: acct.imapPort,
    secure: acct.imapTls,
    doSTARTTLS: mustStartTls(acct.imapTls, acct.imapHost) ? true : undefined,
    tls: { servername },
    auth: {
      user: acct.imapUser || acct.email,
      pass: acct.imapPass
    },
    qresync,
    logger: false
  })
  client.on('error', (err) => {
    console.error(`[imap ${acct.email}]`, err && err.code ? `${err.code} ` : '', (err && err.message) || err)
    if (typeof client.logout === 'function') {
      const p = client.logout()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    }
  })
  client.on('close', () => {
    const pool = pools.get(acct.email.toLowerCase())
    if (pool && pool.client === client) { pool.client = null; pool.connectP = null }
  })
  return client
}

export function isUsable(c) {
  return Boolean(c && c.usable && c.authenticated !== false)
}

export function makePool(acct, connectClient = createImapClient) {
  return {
    client: null,
    connectP: null,
    queue: Promise.resolve(),
    async ensure() {
      if (isUsable(this.client)) return this.client
      if (this.client) { safeLogout(this.client); this.client = null }
      if (!this.connectP) {
        this.connectP = (async () => {
          const client = connectClient(acct)
          try { await client.connect() } catch (e) { safeLogout(client); throw e }
          return client
        })()
      }
      try {
        const c = await this.connectP
        this.client = c
        return c
      } finally {
        this.connectP = null
      }
    },
    async _exec(fn, retry) {
      let lastErr
      for (let i = 0; i < retry; i++) {
        const reused = isUsable(this.client)
        const c = await this.ensure()
        try {
          if (reused && c.mailbox) await c.noop()
          return await fn(c)
        } catch (e) {
          lastErr = e
          const resp = e && e.responseText ? String(e.responseText) : ''
          const authThrottled = e && (e.authenticationFailed || /\[UNAVAILABLE\]\s*Temporary authentication failure/i.test(resp))
          const transient = !authThrottled && (
            String(e && e.message || '') === 'Command failed'
            || String(e && e.message || '').includes('socket was closed unexpectedly')
            || String(e && e.message || '').includes('No response to command')
            || !isUsable(c)
          )
          const wasOurs = this.client === c
          safeLogout(c)
          if (wasOurs) { this.client = null; this.connectP = null }
          if (!transient || authThrottled) throw e
          await pause(300 * (i + 1))
        }
      }
      throw lastErr
    },
    run(fn, retry = 4) {
      const prev = this.queue || Promise.resolve()
      const next = prev.then(() => this._exec(fn, retry))
      this.queue = next.catch(() => {})
      return next
    },
    async reset() {
      const c = this.client
      this.client = null
      this.connectP = null
      if (c) safeLogout(c)
    }
  }
}

export function getPoolFor(acct) {
  const key = String(acct.email).toLowerCase()
  if (!pools.has(key)) pools.set(key, makePool(acct))
  return pools.get(key)
}

export function dropPool(email) {
  const key = String(email).toLowerCase()
  const pool = pools.get(key)
  if (pool) {
    pool.reset().catch(() => {})
    pools.delete(key)
  }
}

export function createSmtpTransporter(acct) {
  if (isSmtpLocked(acct)) throw new LockedPassword('SMTP')
  return smtpTransport({
    host: acct.smtpHost,
    port: acct.smtpPort,
    secure: acct.smtpTls,
    requireTLS: mustStartTls(acct.smtpTls, acct.smtpHost),
    auth: {
      user: acct.smtpUser || acct.email,
      pass: acct.smtpPass
    }
  })
}

const selectable = (m) => !(m.flags && m.flags.has && (m.flags.has('\\Noselect') || m.flags.has('\\NonExistent')))

export async function buildSentSource(messageData, { messageId, date } = {}) {
  const { accountId: _ignored, ...mail } = messageData
  void _ignored
  if (messageId) mail.messageId = messageId
  if (date) mail.date = date
  const node = composeMail(mail)
  node.keepBcc = true
  return node.build()
}

export function findSentPath(boxes) {
  return sentFolder(boxes)?.path ?? null
}

export async function findOrCreateSentPath(client) {
  const found = findSentPath((await client.list()).filter(selectable))
  if (found) return found
  const created = await client.mailboxCreate('Sent')
  return (created && created.path) || 'Sent'
}

async function appendSentOnce(pool, target, raw, { messageId, date }) {
  const append = () => pool.run((client) => client.append(target, raw, ['\\Seen'], date || new Date()), 1)
  try {
    return await append()
  } catch (err) {
    if (!messageId || err?.responseText) throw err
    const uids = await pool.run((client) => uidsWithMessageId(client, target, messageId))
    return uids.length > 0 || append()
  }
}

export async function saveToSentFolder(acct, messageData, { messageId, date, raw: prebuilt } = {}) {
  if (!acct) return false
  let target = 'Sent'
  try {
    const raw = prebuilt || await buildSentSource(messageData, { messageId, date })
    const pool = getPoolFor(acct)
    target = await pool.run((client) => findOrCreateSentPath(client))
    const done = await appendSentOnce(pool, target, raw, { messageId, date })
    if (!done) throw new Error('the server refused the APPEND')
    console.log(`[imap] saved sent mail to ${acct.email} :: ${target} (id=${messageId || 'auto'})`)
    return true
  } catch (err) {
    console.error(`[imap] failed to save sent mail to ${target}:`, (err && err.message) || err)
    return false
  }
}



const VERIFY_TIMEOUT_MS = Number(process.env.LEOPOSTA_VERIFY_TIMEOUT_MS) || 15_000

function describeError(e) {
  if (!e) return 'unknown error'
  if (e.authenticationFailed || /AUTHENTICATIONFAILED|Authentication failed|Invalid credentials|535/i.test(`${e.responseText || ''} ${e.response || ''} ${e.message || ''}`)) {
    return 'wrong user name or password'
  }
  if (e.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(String(e.message))) return 'connection refused'
  if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN' || /ENOTFOUND|EAI_AGAIN/.test(String(e.message))) return 'host not found'
  if (e.code === 'ETIMEDOUT' || /timeout/i.test(String(e.message))) return 'timed out'
  if (/certificate|SSL|TLS|wrong version number/i.test(String(e.message))) return `TLS problem (${e.message})`
  return e.message || String(e)
}

export async function verifyAccount(acct, deps = {}) {
  if (isMailLocked(acct)) throw new LockedPassword('IMAP')
  if (isSmtpLocked(acct)) throw new LockedPassword('SMTP')
  const makeImap = deps.makeImap || ((a) => new ImapFlow({
    host: a.imapHost, port: a.imapPort, secure: a.imapTls,
    doSTARTTLS: mustStartTls(a.imapTls, a.imapHost) ? true : undefined,
    tls: { servername: /^[0-9.]+$/.test(a.imapHost || '') ? undefined : a.imapHost },
    auth: { user: a.imapUser || a.email, pass: a.imapPass || '' },
    logger: false,
    connectionTimeout: VERIFY_TIMEOUT_MS, greetingTimeout: VERIFY_TIMEOUT_MS, socketTimeout: VERIFY_TIMEOUT_MS
  }))
  const makeSmtp = deps.makeSmtp || ((a) => smtpTransport({
    host: a.smtpHost, port: a.smtpPort, secure: a.smtpTls,
    requireTLS: mustStartTls(a.smtpTls, a.smtpHost),
    auth: { user: a.smtpUser || a.email, pass: a.smtpPass || '' },
    connectionTimeout: VERIFY_TIMEOUT_MS, greetingTimeout: VERIFY_TIMEOUT_MS, socketTimeout: VERIFY_TIMEOUT_MS
  }))
  if (!acct.imapHost) throw Object.assign(new Error('IMAP server is required'), { field: 'imap' })
  if (!acct.smtpHost) throw Object.assign(new Error('SMTP server is required'), { field: 'smtp' })
  const imap = makeImap(acct)
  imap.on?.('error', () => {})
  try {
    await imap.connect()
  } catch (e) {
    safeLogout(imap)
    throw Object.assign(new Error(`IMAP login to ${acct.imapHost}:${acct.imapPort} failed: ${describeError(e)}`), { field: 'imap' })
  }
  safeLogout(imap)
  const smtp = makeSmtp(acct)
  try {
    await smtp.verify()
  } catch (e) {
    throw Object.assign(new Error(`SMTP login to ${acct.smtpHost}:${acct.smtpPort} failed: ${describeError(e)}`), { field: 'smtp' })
  } finally {
    smtp.close?.()
  }
}
