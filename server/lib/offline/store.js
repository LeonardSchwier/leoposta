import { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { hrefPath } from '../dav.js'

const SCHEMA_VERSION = 1
const FTS_TEXT_LIMIT = 200000

const folderKey = (p) => crypto.createHash('sha1').update(String(p)).digest('hex').slice(0, 20)
const asOp = (o) => ({ id: o.id, kind: o.kind, folder: o.folder, uid: o.uid, uidvalidity: o.uidvalidity, payload: JSON.parse(o.payload), attempts: o.attempts, lastError: o.last_error, error: o.last_error, created: o.created })
const asEntry = (m) => ({ ...JSON.parse(m.entry), flags: JSON.parse(m.flags) })
const quote = (term) => `"${term.replace(/"/g, '""')}"*`

const SIDE_FILES = ['', '-wal', '-shm']

export function hasMailCopy(dir) {
  const file = path.join(dir, 'store.sqlite')
  if (!fs.existsSync(file)) return false
  const db = new DatabaseSync(file, { readOnly: true })
  try { return !!db.prepare('SELECT 1 FROM folders LIMIT 1').get() } finally { db.close() }
}

function readableOps(file) {
  try {
    const old = new DatabaseSync(file, { readOnly: true })
    try { return old.prepare('SELECT kind, folder, uid, uidvalidity, payload, attempts, last_error, failed, created FROM outbox').all() } finally { old.close() }
  } catch {
    return []
  }
}

function isHealthy(db) {
  try { return db.prepare('PRAGMA quick_check').get().quick_check === 'ok' } catch { return false }
}

function openChecked(file, check) {
  try {
    const db = new DatabaseSync(file)
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON')
    if (!check || isHealthy(db)) return { db, saved: [], recovered: false }
    db.close()
  } catch {
    return rebuild(file)
  }
  return rebuild(file)
}

function rebuild(file) {
  const saved = readableOps(file)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (const suffix of SIDE_FILES) {
    if (fs.existsSync(file + suffix)) fs.renameSync(file + suffix, `${file}.corrupt-${stamp}${suffix.replace('-', '.')}`)
  }
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON')
  return { db, saved, recovered: true }
}

export function openStore(dir, { check = true } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const mailDir = path.join(dir, 'mail')
  fs.mkdirSync(mailDir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'store.sqlite')
  const { db, saved, recovered } = openChecked(file, check)
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS folders (
      path TEXT PRIMARY KEY, delimiter TEXT, special_use TEXT,
      uidvalidity INTEGER, uidnext INTEGER, highestmodseq TEXT, synced_at TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, folder TEXT NOT NULL REFERENCES folders(path) ON DELETE CASCADE,
      uid INTEGER NOT NULL, flags TEXT NOT NULL DEFAULT '[]', date TEXT, size INTEGER DEFAULT 0,
      message_id TEXT, subject TEXT, sender TEXT, recipients TEXT, has_attachment INTEGER DEFAULT 0,
      raw_path TEXT, entry TEXT, UNIQUE (folder, uid)
    );
    CREATE INDEX IF NOT EXISTS messages_by_date ON messages (folder, date);
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL,
      uidvalidity INTEGER, payload TEXT NOT NULL DEFAULT '{}', attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, failed INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dav_collections (
      kind TEXT NOT NULL, href TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', PRIMARY KEY (kind, href)
    );
    CREATE TABLE IF NOT EXISTS dav_objects (
      kind TEXT NOT NULL, collection TEXT NOT NULL, href TEXT NOT NULL, etag TEXT NOT NULL DEFAULT '',
      uid TEXT NOT NULL DEFAULT '', data TEXT NOT NULL, PRIMARY KEY (kind, href)
    );
    CREATE INDEX IF NOT EXISTS dav_objects_by_collection ON dav_objects (kind, collection);
    CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(subject, sender, recipients, body, tokenize = 'unicode61 remove_diacritics 2');
  `)
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('schema', String(SCHEMA_VERSION))
  for (const o of saved) {
    db.prepare('INSERT INTO outbox (kind, folder, uid, uidvalidity, payload, attempts, last_error, failed, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(o.kind, o.folder, o.uid, o.uidvalidity, o.payload, o.attempts, o.last_error, o.failed, o.created)
  }
  if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'raw_bytes')) db.exec('ALTER TABLE messages ADD COLUMN raw_bytes INTEGER')
  if (!db.prepare('PRAGMA table_info(dav_objects)').all().some((c) => c.name === 'verified')) db.exec('ALTER TABLE dav_objects ADD COLUMN verified INTEGER NOT NULL DEFAULT 0')
  if (!db.prepare('PRAGMA table_info(dav_objects)').all().some((c) => c.name === 'published_draft')) db.exec('ALTER TABLE dav_objects ADD COLUMN published_draft INTEGER NOT NULL DEFAULT 0')
  fs.chmodSync(file, 0o600)

  const q = {
    getFolder: db.prepare('SELECT * FROM folders WHERE path = ?'),
    putFolder: db.prepare(`INSERT INTO folders (path, delimiter, special_use, uidvalidity, uidnext, highestmodseq, synced_at)
      VALUES (@path, @delimiter, @special_use, @uidvalidity, @uidnext, @highestmodseq, @synced_at)
      ON CONFLICT(path) DO UPDATE SET delimiter = @delimiter, special_use = @special_use, uidvalidity = @uidvalidity,
        uidnext = @uidnext, highestmodseq = @highestmodseq, synced_at = @synced_at`),
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    putMeta: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    folders: db.prepare('SELECT * FROM folders ORDER BY path'),
    putMessage: db.prepare(`INSERT INTO messages (folder, uid, flags, date, size, message_id, subject, sender, recipients, has_attachment, entry)
      VALUES (@folder, @uid, @flags, @date, @size, @message_id, @subject, @sender, @recipients, @has_attachment, @entry)
      ON CONFLICT(folder, uid) DO UPDATE SET flags = @flags`),
    pageAsc: db.prepare('SELECT uid, flags, entry, date FROM messages WHERE folder = ? ORDER BY date ASC, uid ASC LIMIT ? OFFSET ?'),
    page: db.prepare('SELECT uid, flags, entry FROM messages WHERE folder = ? ORDER BY uid DESC LIMIT ? OFFSET ?'),
    unread: db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE folder = ? AND flags NOT LIKE '%\\\\Seen%'`),
    total: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE folder = ?'),
    setEntry: db.prepare('UPDATE messages SET entry = ? WHERE id = ?'),
    addOp: db.prepare('INSERT INTO outbox (kind, folder, uid, uidvalidity, payload, created) VALUES (?, ?, ?, ?, ?, ?)'),
    pendingOps: db.prepare('SELECT * FROM outbox WHERE failed = 0 ORDER BY id'),
    hasPendingOp: db.prepare('SELECT 1 FROM outbox WHERE id = ? AND failed = 0'),
    failedOps: db.prepare('SELECT * FROM outbox WHERE failed = 1 ORDER BY id'),
    doneOp: db.prepare('DELETE FROM outbox WHERE id = ?'),
    clearFailed: db.prepare('DELETE FROM outbox WHERE failed = 1'),
    failOp: db.prepare('UPDATE outbox SET failed = 1, last_error = ? WHERE id = ?'),
    setPayload: db.prepare('UPDATE outbox SET payload = ? WHERE id = ?'),
    tryOp: db.prepare('UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?'),
    opCounts: db.prepare('SELECT COALESCE(SUM(failed = 0), 0) AS pending, COALESCE(SUM(failed = 1), 0) AS failed FROM outbox'),
    davCollections: db.prepare('SELECT href, name FROM dav_collections WHERE kind = ? ORDER BY href'),
    davPutCollection: db.prepare('INSERT INTO dav_collections (kind, href, name) VALUES (?, ?, ?) ON CONFLICT(kind, href) DO UPDATE SET name = excluded.name'),
    davDropCollections: db.prepare('DELETE FROM dav_collections WHERE kind = ? AND href NOT IN (SELECT value FROM json_each(?))'),
    davDropObjectsOf: db.prepare('DELETE FROM dav_objects WHERE kind = ? AND collection NOT IN (SELECT href FROM dav_collections WHERE kind = ?)'),
    davObjects: db.prepare('SELECT collection, href, etag, uid, data, verified FROM dav_objects WHERE kind = ? AND collection = ? ORDER BY href'),
    publishedCalendar: db.prepare("SELECT uid, etag, data FROM dav_objects WHERE kind = 'calendar' AND collection = ? AND href = ? AND verified = 1 AND published_draft = 1"),
    davPutObject: db.prepare(`INSERT INTO dav_objects (kind, collection, href, etag, uid, data, verified, published_draft) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, href) DO UPDATE SET collection = excluded.collection, etag = excluded.etag, uid = excluded.uid, data = excluded.data, verified = excluded.verified, published_draft = excluded.published_draft`),
    davDelObject: db.prepare('DELETE FROM dav_objects WHERE kind = ? AND href = ?'),
    davEtags: db.prepare('SELECT href, etag, verified FROM dav_objects WHERE kind = ? AND collection = ? ORDER BY href'),
    davCount: db.prepare('SELECT COUNT(*) AS n FROM dav_collections WHERE kind = ?'),
    davObjectCount: db.prepare('SELECT COUNT(*) AS n FROM dav_objects WHERE kind = ?'),
    folderCounts: db.prepare(`SELECT f.path, f.delimiter, f.special_use,
      (SELECT COUNT(*) FROM messages m WHERE m.folder = f.path) AS messages,
      (SELECT COUNT(*) FROM messages m WHERE m.folder = f.path AND m.flags NOT LIKE '%\\\\Seen%') AS unseen
      FROM folders f ORDER BY f.path`),
    uids: db.prepare('SELECT uid FROM messages WHERE folder = ? ORDER BY uid'),
    moveRows: db.prepare("UPDATE messages SET folder = ?, entry = json_set(entry, '$.folder', ?) WHERE folder = ?"),
    delFolder: db.prepare('DELETE FROM folders WHERE path = ?'),
    opsOf: db.prepare("SELECT id FROM outbox WHERE folder = ? AND kind IN ('flags', 'move', 'delete')"),
    rowCount: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE folder = ?'),
    missing: db.prepare('SELECT uid FROM messages WHERE folder = ? AND raw_path IS NULL ORDER BY uid DESC LIMIT ?'),
    one: db.prepare('SELECT * FROM messages WHERE folder = ? AND uid = ?'),
    setBody: db.prepare('UPDATE messages SET raw_path = ?, raw_bytes = ? WHERE id = ?'),
    setPath: db.prepare('UPDATE messages SET raw_path = ? WHERE id = ?'),
    filesIn: db.prepare('SELECT id, uid, raw_path FROM messages WHERE folder = ? AND raw_path IS NOT NULL'),
    setBytes: db.prepare('UPDATE messages SET raw_bytes = ? WHERE id = ?'),
    unsized: db.prepare('SELECT id, raw_path FROM messages WHERE raw_path IS NOT NULL AND raw_bytes IS NULL'),
    bodyBytes: db.prepare('SELECT folder, SUM(raw_bytes) AS bytes FROM messages WHERE raw_path IS NOT NULL GROUP BY folder'),
    setFlags: db.prepare('UPDATE messages SET flags = ? WHERE folder = ? AND uid = ?'),
    del: db.prepare('DELETE FROM messages WHERE id = ?'),
    ftsDel: db.prepare('DELETE FROM search WHERE rowid = ?'),
    ftsPut: db.prepare('INSERT INTO search (rowid, subject, sender, recipients, body) VALUES (?, ?, ?, ?, ?)'),
    withFile: db.prepare('SELECT id, folder, uid, raw_path FROM messages WHERE raw_path IS NOT NULL'),
    clearBody: db.prepare('UPDATE messages SET raw_path = NULL, raw_bytes = NULL WHERE id = ?'),
    findInAsc: db.prepare(`SELECT m.uid, m.flags, m.entry FROM search JOIN messages m ON m.id = search.rowid
      WHERE search MATCH ? AND m.folder = ? ORDER BY m.date ASC LIMIT ?`),
    findIn: db.prepare(`SELECT m.uid, m.flags, m.entry FROM search JOIN messages m ON m.id = search.rowid
      WHERE search MATCH ? AND m.folder = ? ORDER BY m.date DESC LIMIT ?`),
    ftsHas: db.prepare('SELECT 1 AS x FROM search WHERE rowid = ?'),
    idOf: db.prepare('SELECT id, subject, sender, recipients FROM messages WHERE folder = ? AND uid = ?'),
    find: db.prepare(`SELECT m.folder, m.uid, m.subject, m.sender FROM search JOIN messages m ON m.id = search.rowid
      WHERE search MATCH ? ORDER BY m.date DESC LIMIT ?`),
    folderUsage: db.prepare(`SELECT folder, COUNT(*) AS messages, COUNT(raw_path) AS bodies, COALESCE(SUM(size), 0) AS size,
      COALESCE(SUM(size > ?), 0) AS tooLarge FROM messages GROUP BY folder ORDER BY folder`),
    davBytes: db.prepare('SELECT COALESCE(SUM(length(CAST(data AS BLOB))), 0) AS n FROM dav_objects'),
    counts: db.prepare(`SELECT (SELECT COUNT(*) FROM folders) AS folders, COUNT(*) AS messages,
      COUNT(raw_path) AS bodies FROM messages`),
  }

  const bodyPath = (folder, uid) => path.join(mailDir, folderKey(folder), `${uid}.eml`)

  let depth = 0
  const inTransaction = (fn) => {
    if (depth > 0) return fn()
    db.exec('BEGIN')
    depth = 1
    try {
      const out = fn()
      db.exec('COMMIT')
      return out
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    } finally {
      depth = 0
    }
  }

  if (!q.getMeta.get('task-paths') && q.davCount.get('task').n) {
    inTransaction(() => {
      const putList = db.prepare("INSERT OR IGNORE INTO dav_collections (kind, href, name) VALUES ('task', ?, ?)")
      const putItem = db.prepare("INSERT OR IGNORE INTO dav_objects (kind, collection, href, etag, uid, data) VALUES ('task', ?, ?, ?, ?, ?)")
      const old = db.prepare("SELECT href, collection, etag, uid, data FROM dav_objects WHERE kind = 'task' AND (collection LIKE 'http%' OR href LIKE 'http%')")
      const removeList = db.prepare("DELETE FROM dav_collections WHERE kind = 'task' AND href = ?")
      for (const list of q.davCollections.all('task')) {
        const name = hrefPath(list.href)
        if (!name.startsWith('/') || name === list.href) continue
        putList.run(name, list.name)
        removeList.run(list.href)
      }
      for (const row of old.all()) {
        const item = hrefPath(row.href)
        const list = hrefPath(row.collection)
        if (!item.startsWith('/') || !list.startsWith('/')) continue
        q.davDelObject.run('task', row.href)
        putItem.run(list, item, row.etag, row.uid, row.data)
      }
      q.putMeta.run('task-paths', '1')
    })
  }

  const dropFile = (p) => { try { fs.rmSync(p, { force: true }) } catch { return undefined } }
  const sizeOrZero = (p) => { try { return fs.statSync(p).size } catch { return 0 } }

  function storedBytes() {
    const unsized = q.unsized.all()
    if (unsized.length) inTransaction(() => { for (const m of unsized) q.setBytes.run(sizeOrZero(m.raw_path), m.id) })
    return new Map(q.bodyBytes.all().map((f) => [f.folder, f.bytes]))
  }

  function removeRows(folder, uids) {
    inTransaction(() => {
      for (const uid of uids) {
        const m = q.one.get(folder, uid)
        if (!m) continue
        q.ftsDel.run(m.id)
        q.del.run(m.id)
        if (m.raw_path) dropFile(m.raw_path)
      }
    })
  }

  function moveBodies(folder) {
    for (const m of q.filesIn.all(folder)) {
      const target = bodyPath(folder, m.uid)
      if (m.raw_path === target || !fs.existsSync(m.raw_path)) continue
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      fs.renameSync(m.raw_path, target)
      q.setPath.run(target, m.id)
    }
  }

  return {
    dir,
    recovered: () => recovered,
    close: () => db.close(),
    getMeta: (key) => q.getMeta.get(key)?.value ?? null,
    setMeta: (key, value) => { q.putMeta.run(key, String(value)) },
    folders: () => q.folders.all(),
    getFolder: (p) => q.getFolder.get(p) || null,
    setFolder(p, f = {}) {
      const cur = q.getFolder.get(p) || {}
      q.putFolder.run({
        path: p,
        delimiter: f.delimiter ?? cur.delimiter ?? null,
        special_use: f.specialUse ?? cur.special_use ?? null,
        uidvalidity: f.uidvalidity ?? cur.uidvalidity ?? null,
        uidnext: f.uidnext ?? cur.uidnext ?? null,
        highestmodseq: f.highestmodseq == null ? (cur.highestmodseq ?? null) : String(f.highestmodseq),
        synced_at: f.syncedAt ?? cur.synced_at ?? null,
      })
    },
    putMessages(folder, rows) {
      inTransaction(() => {
        for (const r of rows) {
          const known = q.one.get(folder, r.uid)
          q.putMessage.run({
            folder, uid: r.uid, flags: JSON.stringify(r.flags || []), date: r.date || null, size: r.size || 0,
            message_id: r.messageId || null, subject: r.subject || '', sender: r.from || '', recipients: r.to || '',
            has_attachment: r.hasAttachment ? 1 : 0,
            entry: r.entry ? JSON.stringify(r.entry) : null,
          })
          if (!known) {
            const m = q.one.get(folder, r.uid)
            q.ftsPut.run(m.id, m.subject || '', m.sender || '', m.recipients || '', '')
          }
        }
      })
    },
    uids: (folder) => q.uids.all(folder).map((r) => r.uid),
    message: (folder, uid) => q.one.get(folder, uid) || null,
    setFlags: (folder, uid, flags) => q.setFlags.run(JSON.stringify(flags), folder, uid),
    missingBodies: (folder, limit) => q.missing.all(folder, limit).map((r) => r.uid),
    bodyPath,
    saveBody(folder, uid, buffer, text = '', snippet = '') {
      const m = q.one.get(folder, uid)
      if (!m) return false
      const target = bodyPath(folder, uid)
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`
      fs.writeFileSync(tmp, buffer, { mode: 0o600 })
      fs.renameSync(tmp, target)
      inTransaction(() => {
        q.setBody.run(target, Buffer.byteLength(buffer), m.id)
        q.ftsDel.run(m.id)
        q.ftsPut.run(m.id, m.subject || '', m.sender || '', m.recipients || '', String(text).slice(0, FTS_TEXT_LIMIT))
        if (m.entry && snippet) q.setEntry.run(JSON.stringify({ ...JSON.parse(m.entry), snippet }), m.id)
      })
      return true
    },
    entry(folder, uid) {
      const m = q.one.get(folder, uid)
      return m && m.entry ? asEntry(m) : null
    },
    listMessages(folder, limit, offset = 0, ascending = false) {
      const messages = (ascending ? q.pageAsc : q.page).all(folder, limit, offset).filter((m) => m.entry)
        .map((m) => ascending ? { ...asEntry(m), offlinePageDate: m.date ?? '' } : asEntry(m))
      messages.sort((a, b) => (ascending ? 1 : -1) * (new Date(a.date) - new Date(b.date)))
      return { messages, total: q.total.get(folder).n, unreadCount: q.unread.get(folder).n }
    },
    folderList: () => q.folderCounts.all().map((f) => ({ path: f.path, delimiter: f.delimiter, specialUse: f.special_use, messages: f.messages, unseen: f.unseen })),
    transaction: (fn) => inTransaction(fn),
    setCollections(kind, list) {
      inTransaction(() => {
        for (const c of list) q.davPutCollection.run(kind, c.href, c.name || '')
        q.davDropCollections.run(kind, JSON.stringify(list.map((c) => c.href)))
        q.davDropObjectsOf.run(kind, kind)
      })
    },
    collections: (kind) => q.davCollections.all(kind),
    upsertObjects(kind, collection, objects) {
      inTransaction(() => { for (const o of objects) q.davPutObject.run(kind, collection, o.href, o.etag || '', o.uid || '', o.data, o.verified ? 1 : 0, kind === 'calendar' && o.publishedDraft === true ? 1 : 0) })
    },
    removeObjects(kind, hrefs) {
      inTransaction(() => { for (const h of hrefs) q.davDelObject.run(kind, h) })
    },
    davObjects: (kind, collection) => q.davObjects.all(kind, collection),
    publishedCalendar: (collection, href) => q.publishedCalendar.get(collection, href),
    objectEtags: (kind, collection, verifiedOnly = false) => new Map(q.davEtags.all(kind, collection).map((r) => [r.href, verifiedOnly && !r.verified ? null : r.etag])),
    davCounts: () => ({
      calendars: q.davCount.get('calendar').n, events: q.davObjectCount.get('calendar').n,
      books: q.davCount.get('card').n, contacts: q.davObjectCount.get('card').n,
    }),
    enqueue({ kind, folder, uid, payload = {} }) {
      const f = q.getFolder.get(folder)
      return Number(q.addOp.run(kind, folder, uid, f ? f.uidvalidity : null, JSON.stringify(payload), new Date().toISOString()).lastInsertRowid)
    },
    pending: () => q.pendingOps.all().map(asOp),
    hasPendingOp: (id) => !!q.hasPendingOp.get(id),
    failedOps: () => q.failedOps.all().map(asOp),
    completeOp: (id) => { q.doneOp.run(id) },
    dismissFailed: () => Number(q.clearFailed.run().changes),
    failOp: (id, error) => { q.failOp.run(String(error).slice(0, 300), id) },
    noteAttempt: (id, error) => { q.tryOp.run(String(error).slice(0, 300), id) },
    setPayload: (id, payload) => { q.setPayload.run(JSON.stringify(payload), id) },
    syncToDisk: () => { db.prepare('PRAGMA wal_checkpoint(FULL)').all() },
    outboxCounts() { const c = q.opCounts.get(); return { pending: Number(c.pending), failed: Number(c.failed) } },
    applyFlags(folder, uid, add = [], remove = []) {
      const m = q.one.get(folder, uid)
      if (!m) return null
      const next = [...new Set([...JSON.parse(m.flags), ...add])].filter((f) => !remove.includes(f))
      q.setFlags.run(JSON.stringify(next), folder, uid)
      return next
    },
    removeUids: removeRows,
    renameFolderTree(from, to, delimiter) {
      inTransaction(() => {
        const under = (p) => p === from || p.startsWith(from + delimiter)
        const moved = (p) => to + p.slice(from.length)
        for (const f of q.folders.all().filter((r) => under(r.path))) {
          q.putFolder.run({ path: moved(f.path), delimiter: f.delimiter, special_use: f.special_use, uidvalidity: f.uidvalidity,
            uidnext: f.uidnext, highestmodseq: f.highestmodseq, synced_at: f.synced_at })
          q.moveRows.run(moved(f.path), moved(f.path), f.path)
          moveBodies(moved(f.path))
          q.delFolder.run(f.path)
        }
      })
    },
    deleteFolderTree(path, delimiter) {
      inTransaction(() => {
        for (const f of q.folders.all().filter((r) => r.path === path || r.path.startsWith(path + delimiter))) {
          removeRows(f.path, q.uids.all(f.path).map((r) => r.uid))
          for (const o of q.opsOf.all(f.path)) q.doneOp.run(o.id)
          q.delFolder.run(f.path)
        }
      })
    },
    dropFolder(folder) {
      if (!q.getFolder.get(folder)) return
      inTransaction(() => {
        removeRows(folder, q.uids.all(folder).map((r) => r.uid))
        q.delFolder.run(folder)
      })
    },
    dropEmptyFolder(path) {
      if (q.rowCount.get(path).n === 0) q.delFolder.run(path)
    },
    resetFolder(folder, uidvalidity) {
      removeRows(folder, q.uids.all(folder).map((r) => r.uid))
      const cur = q.getFolder.get(folder) || {}
      q.putFolder.run({ path: folder, delimiter: cur.delimiter ?? null, special_use: cur.special_use ?? null,
        uidvalidity, uidnext: null, highestmodseq: null, synced_at: null })
    },
    searchEntries(folder, text, limit = 50, ascending = false) {
      const terms = String(text).split(/\s+/).filter(Boolean).slice(0, 12).map(quote)
      if (!terms.length) return []
      return (ascending ? q.findInAsc : q.findIn).all(terms.join(' '), folder, limit).filter((m) => m.entry).map(asEntry)
    },
    search(text, limit = 50) {
      const terms = String(text).split(/\s+/).filter(Boolean).slice(0, 12).map(quote)
      if (!terms.length) return []
      return q.find.all(terms.join(' '), limit)
    },
    repair() {
      let requeued = 0
      let orphans = 0
      const known = new Set()
      for (const m of q.withFile.all()) {
        if (fs.existsSync(m.raw_path)) known.add(m.raw_path)
        else {
          q.clearBody.run(m.id)
          q.ftsDel.run(m.id)
          const meta = q.idOf.get(m.folder, m.uid)
          q.ftsPut.run(m.id, meta.subject || '', meta.sender || '', meta.recipients || '', '')
          requeued++
        }
      }
      for (const sub of fs.readdirSync(mailDir)) {
        const d = path.join(mailDir, sub)
        for (const f of fs.readdirSync(d)) {
          const p = path.join(d, f)
          if (!known.has(p)) { dropFile(p); orphans++ }
        }
      }
      return { requeued, orphans }
    },
    counts() {
      const c = q.counts.get()
      const bytes = [...storedBytes().values()].reduce((sum, n) => sum + n, 0)
      return { folders: c.folders, messages: c.messages, bodies: c.bodies, bytes }
    },
    usage(maxBytes) {
      const stored = storedBytes()
      const folders = q.folderUsage.all(maxBytes).map((f) => ({ path: f.folder, messages: f.messages, bodies: f.bodies, bytes: stored.get(f.folder) || 0, serverBytes: f.size, tooLarge: f.tooLarge }))
      const mail = folders.reduce((sum, f) => sum + f.bytes, 0)
      const database = SIDE_FILES.reduce((sum, suffix) => sum + sizeOrZero(file + suffix), 0)
      const dav = q.davBytes.get().n
      const index = Math.max(0, database - dav)
      return {
        mail, index, dav, total: mail + database,
        estimate: folders.reduce((sum, f) => sum + f.serverBytes, 0),
        tooLarge: folders.reduce((sum, f) => sum + f.tooLarge, 0),
        folders: folders.map(({ path: p, messages, bodies, bytes, tooLarge }) => ({ path: p, messages, bodies, bytes, tooLarge })),
      }
    },
  }
}
