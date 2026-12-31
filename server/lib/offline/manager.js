import fs from 'node:fs'
import path from 'node:path'
import { openStore, hasMailCopy } from './store.js'
import { isMailLocked, isDavLocked } from '../credentialLocks.js'
import { checkStore } from './check.js'
import { syncAccount, DEFAULT_MAX_BYTES } from './sync.js'
import { flushOutbox } from './outbox.js'
import { hasFreeSpace } from './diskSpace.js'
import { syncDav } from './davSync.js'
import { flushDavOutbox } from './davOps.js'
import { isDavConfigured } from '../dav.js'
import { realDav } from '../davCollections.js'
import { after, cancel } from '../timers.js'
import { DEFAULT_SCOPE, normalizeScope } from './scope.js'
import { readJsonFile, writeFileAtomic } from '../jsonFile.js'


const isDamaged = (e) => e?.code === 'ERR_SQLITE_ERROR' && [11, 26].includes(e.errcode & 0xff)
const emptyUsage = () => ({ mail: 0, index: 0, dav: 0, total: 0, estimate: 0, tooLarge: 0, folders: [] })
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const CHECK_MS = 24 * 60 * 60 * 1000

export function createManager({ dataDir, accounts, makeClient, dav = realDav, hasRoom = null, maxBytes = DEFAULT_MAX_BYTES, intervalMs = 5 * 60 * 1000, now = Date.now, check = checkStore }) {
  const root = path.join(dataDir, 'offline')
  const runs = new Map()
  const info = new Map()
  let timer = null
  let stopped = false
  let started = false
  const cancelled = new Set()
  const checkedAt = new Map()
  const checking = new Map()
  const lastChanges = new Map()
  const pausedFile = path.join(root, 'paused.json')
  const loadPaused = () => {
    const list = readJsonFile(pausedFile, { fallback: [], isValid: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string') })
    return new Set(list.map(keyOf))
  }
  let paused = new Set()
  const savePaused = (key, value) => {
    const next = new Set(paused)
    if (value) next.add(key)
    else next.delete(key)
    if (!next.size) fs.rmSync(pausedFile, { force: true })
    else {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 })
      writeFileAtomic(pausedFile, JSON.stringify([...next]))
    }
    paused = next
  }
  const scopeFile = path.join(root, 'scope.json')
  let scopes = new Map()
  let scopesLoaded = false
  const loadScopes = () => {
    if (scopesLoaded) return
    const saved = readJsonFile(scopeFile, { fallback: {}, isValid: (v) => v && typeof v === 'object' && !Array.isArray(v) })
    for (const [k, v] of Object.entries(saved)) {
      const ok = normalizeScope(v)
      if (ok) scopes.set(k, ok)
    }
    scopesLoaded = true
  }
  const saveScope = (key, value) => {
    const next = new Map(scopes)
    if (value.scope === DEFAULT_SCOPE.scope && value.skip.length === 0) next.delete(key)
    else next.set(key, value)
    if (!next.size) fs.rmSync(scopeFile, { force: true })
    else {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 })
      writeFileAtomic(scopeFile, JSON.stringify(Object.fromEntries(next)))
    }
    scopes = next
  }
  const scopeOf = (acct) => { loadScopes(); return scopes.get(keyOf(acct.email)) || DEFAULT_SCOPE }

  const keyOf = (email) => String(email).toLowerCase()
  let pausedLoaded = false
  const isPaused = (acct) => {
    if (!pausedLoaded) {
      paused = loadPaused()
      pausedLoaded = true
    }
    return paused.has(keyOf(acct.email))
  }
  const dirOf = (acct) => {
    if (!SAFE_ID.test(String(acct.id || ''))) throw new Error('account id is not usable as a folder name')
    return path.join(root, acct.id)
  }
  const entry = (acct) => {
    const k = keyOf(acct.email)
    if (!info.has(k)) info.set(k, { email: acct.email, state: 'waiting', folders: 0, messages: 0, bodies: 0, bytes: 0, usage: emptyUsage(), available: [], resynced: 0, messageLimit: maxBytes, failed: [], done: false, paused: '', lastRun: null, error: '', dav: { state: 'off', calendars: 0, events: 0, books: 0, contacts: 0, failed: [], error: '' } })
    return info.get(k)
  }

  function recheckIfDamaged(acct, err) {
    if (isDamaged(err)) checkedAt.delete(keyOf(acct.email))
  }

  async function openForRun(acct, dir) {
    const k = keyOf(acct.email)
    const age = now() - checkedAt.get(k)
    if (!(age >= 0 && age < CHECK_MS)) {
      const done = Promise.resolve(check(dir))
      checking.set(k, done)
      try {
        await done
      } finally {
        checking.delete(k)
      }
      checkedAt.set(k, now())
    }
    return openStore(dir, { check: false })
  }

  const unavailable = 'Offline preferences could not be read.'

  async function run(acct) {
    const e = entry(acct)
    let held
    try {
      held = isPaused(acct)
      loadScopes()
    } catch {
      e.state = 'error'
      e.error = unavailable
      emit()
      return
    }
    if (held) return runPaused(acct, e)
    e.state = 'syncing'
    e.error = ''
    emit()
    let store
    let client
    try {
      store = await openForRun(acct, dirOf(acct))
      if (isMailLocked(acct)) { e.state = 'idle'; return }
      client = makeClient(acct)
      await client.connect()
      await flushOutbox({ client, store, acct, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      await syncAccount({
        client, store, maxBytes, scope: scopeOf(acct), shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) || paused.has(keyOf(acct.email)), hasRoom: () => (hasRoom ? hasRoom() : hasFreeSpace(dirOf(acct))),
        onProgress: (p) => { Object.assign(e, { folders: p.folders, available: p.available, resynced: p.resynced, messages: p.messages, bodies: p.bodies, bytes: p.bytes, usage: p.usage, failed: p.failed, done: p.done, paused: p.paused }); notify() },
      })
      e.state = 'idle'
      e.lastRun = new Date().toISOString()
    } catch (err) {
      recheckIfDamaged(acct, err)
      e.state = 'error'
      e.error = String((err && err.message) || err).slice(0, 300)
    } finally {
      if (client && typeof client.logout === 'function') await Promise.resolve(client.logout()).catch(() => {})
      if (store && !stopped && !cancelled.has(keyOf(acct.email))) await runDav(acct, store, e, paused.has(keyOf(acct.email)))
      if (store) {
        try {
          e.usage = store.usage(maxBytes)
        } catch (err) {
          recheckIfDamaged(acct, err)
          e.state = 'error'
          e.error = String((err && err.message) || err).slice(0, 300)
        } finally {
          store.close()
        }
      }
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

  async function runPaused(acct, e) {
    e.error = ''
    let dir
    try { dir = dirOf(acct) } catch { return }
    if (!fs.existsSync(path.join(dir, 'store.sqlite'))) { e.state = 'idle'; emit(); return }
    e.state = 'syncing'
    emit()
    let store
    let client
    try {
      store = await openForRun(acct, dir)
      if (store.outboxCounts().pending > 0 && !isMailLocked(acct)) {
        client = makeClient(acct)
        await client.connect()
        await flushOutbox({ client, store, acct, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      }
      e.state = 'idle'
    } catch (err) {
      recheckIfDamaged(acct, err)
      e.state = 'error'
      e.error = String((err && err.message) || err).slice(0, 300)
    } finally {
      if (client && typeof client.logout === 'function') await Promise.resolve(client.logout()).catch(() => {})
      if (store && !stopped && !cancelled.has(keyOf(acct.email))) await runDav(acct, store, e, true)
      if (store) store.close()
      emit()
    }
  }

  async function runDav(acct, store, e, flushOnly = false) {
    if (!isDavConfigured(acct) || isDavLocked(acct)) { e.dav = { ...e.dav, state: 'off', error: '' }; return }
    e.dav = { ...e.dav, state: 'syncing', error: '' }
    try {
      await flushDavOutbox({ acct, store, dav, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) })
      if (flushOnly) { e.dav = { ...e.dav, state: 'idle', error: '' }; return }
      const r = await syncDav({ acct, store, dav, shouldStop: () => stopped || cancelled.has(keyOf(acct.email)) || paused.has(keyOf(acct.email)) })
      e.dav = { state: 'idle', calendars: r.calendars, events: r.events, books: r.books, contacts: r.contacts, failed: r.failed, error: '' }
    } catch (err) {
      recheckIfDamaged(acct, err)
      e.dav = { ...e.dav, state: 'error', error: String((err && err.message) || err).slice(0, 300) }
    }
  }

  function peekChanges(acct) {
    const none = { pending: 0, failed: 0, failedList: [] }
    let dir
    try { dir = dirOf(acct) } catch { return none }
    if (!fs.existsSync(path.join(dir, 'store.sqlite'))) return none
    const k = keyOf(acct.email)
    if (checking.has(k)) return lastChanges.get(k) || none
    const read = (options) => {
      let store
      try {
        store = openStore(dir, options)
        const c = store.outboxCounts()
        const changes = { ...c, failedList: store.failedOps().map((o) => ({ kind: o.kind, folder: o.folder, uid: o.uid, error: o.error })) }
        lastChanges.set(k, changes)
        return changes
      } finally {
        store?.close()
      }
    }
    try {
      return read({ check: false })
    } catch (e) {
      if (!isDamaged(e)) throw e
      checkedAt.delete(keyOf(acct.email))
      return read()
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
    hasMailCopy(acct) {
      try { return hasMailCopy(dirOf(acct)) } catch { return false }
    },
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
    isPaused,
    async setPaused(email, value) {
      const acct = accounts().find((a) => keyOf(a.email) === keyOf(email))
      if (!acct) return false
      isPaused(acct)
      savePaused(keyOf(acct.email), value)
      emit()
      if (!value && started && !stopped) syncNow(acct.email)
      return true
    },
    async dismissFailed(acct) {
      const done = await this.withCopy(acct, (store) => store.dismissFailed())
      return done ?? 0
    },
    async withCopy(acct, fn) {
      let dir
      try { dir = dirOf(acct) } catch { return undefined }
      if (!fs.existsSync(path.join(dir, 'store.sqlite'))) return undefined
      await checking.get(keyOf(acct.email))?.catch(() => {})
      const use = async (options) => {
        let store
        try {
          store = openStore(dir, options)
          const before = store.outboxCounts()
          const out = await fn(store)
          const after = store.outboxCounts()
          if (after.pending !== before.pending || after.failed !== before.failed) notify()
          return out
        } finally {
          store?.close()
        }
      }
      try {
        return await use({ check: false })
      } catch (e) {
        if (!isDamaged(e)) throw e
      checkedAt.delete(keyOf(acct.email))
        return use()
      }
    },
    accountSaved(email) { if (started && !stopped) syncNow(email) },
    scopeOf,
    async setScope(email, value) {
      const acct = accounts().find((a) => keyOf(a.email) === keyOf(email))
      const next = normalizeScope(value)
      if (!acct || !next) return null
      loadScopes()
      saveScope(keyOf(acct.email), next)
      emit()
      if (started && !stopped) syncNow(acct.email)
      return next
    },
    status: () => ({
      accounts: accounts().map((a) => {
        const e = entry(a)
        const changes = peekChanges(a)
        let reason = e.paused
        try {
          if (isPaused(a)) reason = 'user'
          return { ...e, paused: reason, scope: scopeOf(a), changes }
        } catch {
          return { ...e, state: 'error', error: unavailable, paused: reason, scope: DEFAULT_SCOPE, changes }
        }
      }),
    }),
    async removeCopy(acct) {
      const k = keyOf(acct.email)
      cancelled.add(k)
      if (runs.has(k)) await runs.get(k).catch(() => {})
      cancelled.delete(k)
      info.delete(k)
      lastChanges.delete(k)
      checkedAt.delete(k)
      let failure
      try {
        if (isPaused(acct)) savePaused(k, false)
      } catch (error) {
        failure = error
      }
      try {
        loadScopes()
        if (scopes.has(k)) saveScope(k, DEFAULT_SCOPE)
      } catch (error) {
        failure ??= error
      }
      let dir
      try { dir = dirOf(acct) } catch { if (failure) throw failure; return }
      fs.rmSync(dir, { recursive: true, force: true })
      if (failure) throw failure
    },
  }
  return api
}
