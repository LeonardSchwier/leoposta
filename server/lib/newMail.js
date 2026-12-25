import { every, stop } from './timers.js'
import { createImapClient, isUsable } from './imap.js'

const SHOWN = 3

export function watchedFolders(settings, email) {
  const chosen = settings.folders?.[email]
  return Array.isArray(chosen) ? chosen : ['INBOX']
}

function view(m) {
  const sender = m.envelope?.from?.[0] || {}
  return { uid: m.uid, from: sender.name || sender.address || '', subject: m.envelope?.subject || '' }
}

export function createNewMailWatcher({
  accounts,
  settings,
  isLocked = () => false,
  connect = createImapClient,
  intervalMs = 60_000,
  log = (message) => console.warn(message)
}) {
  const listeners = new Set()
  const clients = new Map()
  const cursors = new Map()
  let timer
  let running = null
  let again = false

  function drop(email) {
    const client = clients.get(email)
    if (!client) return
    clients.delete(email)
    try { client.close() } catch {}
  }

  function dropAll() {
    for (const email of [...clients.keys()]) drop(email)
  }

  async function clientFor(acct) {
    const existing = clients.get(acct.email)
    if (existing && isUsable(existing)) return existing
    drop(acct.email)
    const client = connect(acct)
    client.on?.('error', () => {})
    clients.set(acct.email, client)
    await client.connect()
    return client
  }

  async function checkFolder(client, acct, folder) {
    const key = JSON.stringify([acct.email, folder])
    const lock = await client.getMailboxLock(folder, { readOnly: true })
    try {
      await client.noop()
      const uidValidity = String(client.mailbox?.uidValidity ?? '')
      const exists = client.mailbox?.exists || 0
      const cursor = cursors.get(key)
      if (!cursor || cursor.uidValidity !== uidValidity) {
        let top = 0
        if (exists > 0) {
          for await (const m of client.fetch('*', { uid: true })) top = Math.max(top, m.uid || 0)
        }
        cursors.set(key, { uidValidity, lastUid: top })
        return
      }
      if (exists === 0) return
      const fresh = []
      let top = cursor.lastUid
      for await (const m of client.fetch(`${cursor.lastUid + 1}:*`, { uid: true, envelope: true, flags: true }, { uid: true })) {
        if (m.uid <= cursor.lastUid) continue
        top = Math.max(top, m.uid)
        if (!m.flags?.has('\\Seen')) fresh.push(m)
      }
      cursor.lastUid = top
      if (fresh.length === 0) return
      fresh.sort((a, b) => a.uid - b.uid)
      const event = { account: acct.email, folder, count: fresh.length, messages: fresh.slice(-SHOWN).map(view) }
      for (const listener of listeners) listener(event)
    } finally {
      lock.release()
    }
  }

  async function pass() {
    const current = settings()
    if (!current.enabled) {
      cursors.clear()
      dropAll()
      return
    }
    for (const acct of accounts()) {
      if (listeners.size === 0) return
      const folders = watchedFolders(current, acct.email)
      if (isLocked(acct) || folders.length === 0) {
        drop(acct.email)
        continue
      }
      try {
        const client = await clientFor(acct)
        for (const folder of folders) {
          try {
            await checkFolder(client, acct, folder)
          } catch (err) {
            log(`New mail check of a folder failed: ${err.message}`)
          }
        }
      } catch (err) {
        drop(acct.email)
        log(`New mail check of an account failed: ${err.message}`)
      }
    }
    if (listeners.size === 0) dropAll()
  }

  function check() {
    if (running) {
      again = true
      return running
    }
    if (listeners.size === 0) return Promise.resolve()
    running = (async () => {
      try {
        do {
          again = false
          await pass()
        } while (again && listeners.size > 0)
      } finally {
        running = null
      }
    })()
    return running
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
      dropAll()
    }
  }

  return { subscribe, check }
}
