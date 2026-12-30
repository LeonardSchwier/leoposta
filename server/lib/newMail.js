import { advance } from './notificationCore.js'
import { every, stop } from './timers.js'
import { createImapClient, isUsable } from './imap.js'

const SHOWN = 3
const MAX_INTERVALS_AFTER_REFUSAL = 30
const MAX_INTERVALS_UNREACHABLE = 5
const CONNECTION_FIELDS = ['imapHost', 'imapPort', 'imapTls', 'imapUser', 'imapPass']

export function watchedFolders(settings, email) {
  const chosen = settings.folders?.[email]
  return Array.isArray(chosen) ? chosen : ['INBOX']
}

function view(m) {
  const sender = m.envelope?.from?.[0] || {}
  return { uid: m.uid, from: sender.name || sender.address || '', subject: m.envelope?.subject || '' }
}

const fingerprint = (acct) => JSON.stringify(CONNECTION_FIELDS.map((f) => acct[f] ?? null))

export function createNewMailWatcher({
  accounts,
  settings,
  isLocked = () => false,
  connect = createImapClient,
  intervalMs = 60_000,
  now = () => Date.now(),
  log = (message) => console.warn(message)
}) {
  const listeners = new Set()
  const states = new Map()
  let timer

  function drop(state) {
    const client = state.client
    state.client = null
    if (client) {
      try { client.close() } catch {}
    }
  }

  function forget(email) {
    const state = states.get(email)
    if (!state) return
    states.delete(email)
    drop(state)
  }

  function stateFor(acct) {
    const print = fingerprint(acct)
    if (states.get(acct.email)?.print !== print) {
      forget(acct.email)
      states.set(acct.email, { print, client: null, cursors: new Map(), failures: 0, retryAt: 0, running: null, again: false })
    }
    return states.get(acct.email)
  }

  const live = (email, state) => states.get(email) === state

  async function clientFor(acct, state) {
    if (state.client && isUsable(state.client)) return state.client
    drop(state)
    const client = connect(acct)
    client.on?.('error', () => {})
    state.client = client
    await client.connect()
    return client
  }

  const watched = (email, folder) => watchedFolders(settings(), email).includes(folder)

  async function checkFolder(client, acct, state, folder) {
    const lock = await client.getMailboxLock(folder, { readOnly: true })
    try {
      await client.noop()
      if (!client.mailbox) throw new Error('the connection to the mail server was lost')
      const uidValidity = String(client.mailbox.uidValidity ?? '')
      const exists = client.mailbox.exists || 0
      const cursor = state.cursors.get(folder)
      if (!cursor || cursor.uidValidity !== uidValidity) {
        let top = 0
        if (exists > 0) {
          for await (const m of client.fetch('*', { uid: true })) top = Math.max(top, m.uid || 0)
        }
        if (watched(acct.email, folder)) state.cursors.set(folder, { uidValidity, lastUid: top })
        return
      }
      if (exists === 0) return
      const fresh = []
      let top = cursor.lastUid
      for await (const m of client.fetch(`${cursor.lastUid + 1}:*`, { uid: true, envelope: true, flags: true }, { uid: true })) {
        if (advance(cursor.lastUid, Number(uidValidity), Number(cursor.uidValidity), m.uid) < 0) continue
        top = Math.max(top, m.uid)
        if (!m.flags?.has('\\Seen')) fresh.push(m)
      }
      if (listeners.size === 0 || !live(acct.email, state) || state.cursors.get(folder) !== cursor) return
      cursor.lastUid = top
      if (fresh.length === 0) return
      fresh.sort((a, b) => a.uid - b.uid)
      const event = { account: acct.email, folder, count: fresh.length, messages: fresh.slice(-SHOWN).map(view) }
      for (const listener of listeners) listener(event)
    } finally {
      lock.release()
    }
  }

  async function checkAccount(acct, state) {
    if (now() < state.retryAt) return
    try {
      const client = await clientFor(acct, state)
      for (const folder of watchedFolders(settings(), acct.email)) {
        if (!watched(acct.email, folder)) continue
        try {
          await checkFolder(client, acct, state, folder)
        } catch (err) {
          if (!client.mailbox && !isUsable(client)) throw err
          log(`New mail check of a folder failed: ${err.message}`)
        }
      }
      state.failures = 0
    } catch (err) {
      drop(state)
      state.failures++
      const most = err.authenticationFailed ? MAX_INTERVALS_AFTER_REFUSAL : MAX_INTERVALS_UNREACHABLE
      state.retryAt = now() + Math.min(2 ** (state.failures - 1) - 1, most) * intervalMs
      log(`New mail check of an account failed: ${err.message}`)
    }
    if (listeners.size === 0 || !live(acct.email, state)) drop(state)
  }

  function runAccount(acct, state) {
    if (state.running) {
      state.again = true
      return state.running
    }
    state.running = (async () => {
      try {
        do {
          state.again = false
          await checkAccount(acct, state)
        } while (state.again && listeners.size > 0 && live(acct.email, state))
      } finally {
        state.running = null
      }
    })()
    return state.running
  }

  function settingsChanged() {
    const current = settings()
    for (const [email, state] of states) {
      const folders = current.enabled ? watchedFolders(current, email) : []
      if (folders.length === 0) {
        forget(email)
        continue
      }
      for (const folder of [...state.cursors.keys()]) if (!folders.includes(folder)) state.cursors.delete(folder)
      state.retryAt = 0
    }
  }

  async function check() {
    if (listeners.size === 0) return
    const current = settings()
    const wanted = current.enabled
      ? accounts().filter((a) => !isLocked(a) && watchedFolders(current, a.email).length > 0)
      : []
    const emails = new Set(wanted.map((a) => a.email))
    for (const email of [...states.keys()]) if (!emails.has(email)) forget(email)
    await Promise.all(wanted.map((acct) => runAccount(acct, stateFor(acct))))
  }

  function subscribe(listener) {
    listeners.add(listener)
    if (listeners.size === 1) {
      timer = every(intervalMs, () => { check() })
      check()
    }
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return
      stop(timer)
      for (const state of states.values()) drop(state)
    }
  }

  return { subscribe, check, settingsChanged }
}
