import fs from 'node:fs'
import path from 'node:path'
import { openStore } from './store.js'
import { syncAccount, DEFAULT_MAX_BYTES } from './sync.js'
import { flushOutbox } from './outbox.js'
import { hasFreeSpace } from './diskSpace.js'
import { syncDav } from './davSync.js'
import { flushDavOutbox } from './davOps.js'
import { isDavConfigured } from '../dav.js'
import { realDav } from '../davCollections.js'
import { after, cancel } from '../timers.js'

const emptyUsage = () => ({ mail: 0, index: 0, dav: 0, total: 0, estimate: 0, tooLarge: 0, folders: [] })
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function createManager({ dataDir, accounts, makeClient, dav = realDav, hasRoom = null, maxBytes = DEFAULT_MAX_BYTES, intervalMs = 5 * 60 * 1000 }) {
  const root = path.join(dataDir, 'offline')
  const runs = new Map()
  const info = new Map()
  let timer = null
  let stopped = false
  let started = false
  const cancelled = new Set()

  const keyOf = (email) => String(email).toLowerCase()
  const dirOf = (acct) => {
    if (!SAFE_ID.test(String(acct.id || ''))) throw new Error('account id is not usable as a folder name')
    return path.join(root, acct.id)
  }
  const entry = (acct) => {
    const k = keyOf(acct.email)
    if (!info.has(k)) info.set(k, { email: acct.email, state: 'waiting', folders: 0, messages: 0, bodies: 0, bytes: 0, usage: emptyUsage(), messageLimit: maxBytes, failed: [], done: false, paused: '', lastRun: null, error: '', dav: { state: 'off', calendars: 0, events: 0, books: 0, contacts: 0, failed: [], error: '' } })
    return info.get(k)
  }

  async function run(acct) {
    const e = entry(acct)
    e.state = 'syncing'
    e.error = ''
    emit()
    let store
    let client
    try {
      store = openStore(dirOf(acct))
      store.repair()
      client = makeClient(acct)
      await client.connect()
      await flushOutbox({ client, store, acct, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      await syncAccount({
        client, store, maxBytes, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)), hasRoom: () => (hasRoom ? hasRoom() : hasFreeSpace(dirOf(acct))),
        onProgress: (p) => { Object.assign(e, { folders: p.folders, messages: p.messages, bodies: p.bodies, bytes: p.bytes, usage: p.usage, failed: p.failed, done: p.done, paused: p.paused }); notify() },
      })
      e.state = 'idle'
      e.lastRun = new Date().toISOString()
    } catch (err) {
      e.state = 'error'
      e.error = String((err && err.message) || err).slice(0, 300)
    } finally {
      if (client && typeof client.logout === 'function') await Promise.resolve(client.logout()).catch(() => {})
      if (store && !stopped && !cancelled.has(keyOf(acct.email))) await runDav(acct, store, e)
      if (store) { e.usage = store.usage(maxBytes); store.close() }
      emit()
    }
  }

  const again = new Set()
  const listeners = new Set()
  let pendingEmit = null

  const emit = () => {
    if (pendingEmit) { cancel(pendingEmit); pendingEmit = null }
    if (!listeners.size) return
    const status = api.status()
    for (const listener of listeners) listener(status)
  }
  const notify = () => {
    if (pendingEmit || !listeners.size) return
    pendingEmit = after(300, () => { pendingEmit = null; emit() })
    if (pendingEmit.unref) pendingEmit.unref()
  }

  async function runDav(acct, store, e) {
    if (!isDavConfigured(acct)) { e.dav = { ...e.dav, state: 'off' }; return }
    e.dav = { ...e.dav, state: 'syncing', error: '' }
    try {
      await flushDavOutbox({ acct, store, dav, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      const r = await syncDav({ acct, store, dav, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      e.dav = { state: 'idle', calendars: r.calendars, events: r.events, books: r.books, contacts: r.contacts, failed: r.failed, error: '' }
    } catch (err) {
      e.dav = { ...e.dav, state: 'error', error: String((err && err.message) || err).slice(0, 300) }
    }
  }

  async function runDav(acct, store, e) {
    if (!isDavConfigured(acct)) { e.dav = { ...e.dav, state: 'off' }; return }
    e.dav = { ...e.dav, state: 'syncing', error: '' }
    try {
      await flushDavOutbox({ acct, store, dav, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      const r = await syncDav({ acct, store, dav, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      e.dav = { state: 'idle', calendars: r.calendars, events: r.events, books: r.books, contacts: r.contacts, failed: r.failed, error: '' }
    } catch (err) {
      e.dav = { ...e.dav, state: 'error', error: String((err && err.message) || err).slice(0, 300) }
    }
  }

  function peekChanges(acct) {
    const none = { pending: 0, failed: 0, failedList: [] }
    let dir
    try { dir = dirOf(acct) } catch { return none }
    if (!fs.existsSync(path.join(dir, 'store.sqlite'))) return none
    const store = openStore(dir)
    try {
      const c = store.outboxCounts()
      return { ...c, failedList: store.failedOps().map((o) => ({ kind: o.kind, folder: o.folder, uid: o.uid, error: o.error })) }
    } finally {
      store.close()
    }
  }

  function syncNow(email) {
    const acct = accounts().find((a) => keyOf(a.email) === keyOf(email))
    if (!acct) return Promise.resolve(false)
    const k = keyOf(acct.email)
    if (runs.has(k)) { again.add(k); return runs.get(k) }
    const p = run(acct).then(() => {
      runs.delete(k)
      if (again.delete(k) && !stopped && !cancelled.has(k)) return syncNow(acct.email)
      return undefined
    }, (e) => { runs.delete(k); throw e })
    runs.set(k, p)
    return p
  }

  const syncAll = () => Promise.all(accounts().map((a) => syncNow(a.email)))

  const api = {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    start() {
      stopped = false
      started = true
      const tick = () => {
        timer = null
        syncAll().finally(() => { if (!stopped) { timer = after(intervalMs, tick); if (timer.unref) timer.unref() } })
      }
      tick()
    },
    stop() {
      stopped = true
      if (timer) cancel(timer)
      timer = null
    },
    syncNow,
    async dismissFailed(acct) {
      const done = await this.withCopy(acct, (store) => store.dismissFailed())
      return done ?? 0
    },
    async withCopy(acct, fn) {
      let dir
      try { dir = dirOf(acct) } catch { return undefined }
      if (!fs.existsSync(path.join(dir, 'store.sqlite'))) return undefined
      const store = openStore(dir)
      const before = store.outboxCounts()
      try {
        return await fn(store)
      } finally {
        const after = store.outboxCounts()
        store.close()
        if (after.pending !== before.pending || after.failed !== before.failed) notify()
      }
    },
    accountSaved(email) { if (started && !stopped) syncNow(email) },
    status: () => ({ accounts: accounts().map((a) => ({ ...entry(a), changes: peekChanges(a) })) }),
    async removeCopy(acct) {
      const k = keyOf(acct.email)
      cancelled.add(k)
      if (runs.has(k)) await runs.get(k).catch(() => {})
      cancelled.delete(k)
      info.delete(k)
      let dir
      try { dir = dirOf(acct) } catch { return }
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
  return api
}
