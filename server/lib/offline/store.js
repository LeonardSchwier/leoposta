import { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const SCHEMA_VERSION = 1
const FTS_TEXT_LIMIT = 200000

const folderKey = (p) => crypto.createHash('sha1').update(String(p)).digest('hex').slice(0, 20)
const quote = (term) => `"${term.replace(/"/g, '""')}"`

export function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const mailDir = path.join(dir, 'mail')
  fs.mkdirSync(mailDir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'store.sqlite')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON')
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
      raw_path TEXT, UNIQUE (folder, uid)
    );
    CREATE INDEX IF NOT EXISTS messages_by_date ON messages (folder, date);
    CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(subject, sender, recipients, body, tokenize = 'unicode61 remove_diacritics 2');
  `)
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('schema', String(SCHEMA_VERSION))
  fs.chmodSync(file, 0o600)

  const q = {
    getFolder: db.prepare('SELECT * FROM folders WHERE path = ?'),
    putFolder: db.prepare(`INSERT INTO folders (path, delimiter, special_use, uidvalidity, uidnext, highestmodseq, synced_at)
      VALUES (@path, @delimiter, @special_use, @uidvalidity, @uidnext, @highestmodseq, @synced_at)
      ON CONFLICT(path) DO UPDATE SET delimiter = @delimiter, special_use = @special_use, uidvalidity = @uidvalidity,
        uidnext = @uidnext, highestmodseq = @highestmodseq, synced_at = @synced_at`),
    folders: db.prepare('SELECT * FROM folders ORDER BY path'),
    putMessage: db.prepare(`INSERT INTO messages (folder, uid, flags, date, size, message_id, subject, sender, recipients, has_attachment)
      VALUES (@folder, @uid, @flags, @date, @size, @message_id, @subject, @sender, @recipients, @has_attachment)
      ON CONFLICT(folder, uid) DO UPDATE SET flags = @flags`),
    uids: db.prepare('SELECT uid FROM messages WHERE folder = ? ORDER BY uid'),
    missing: db.prepare('SELECT uid FROM messages WHERE folder = ? AND raw_path IS NULL ORDER BY uid DESC LIMIT ?'),
    one: db.prepare('SELECT * FROM messages WHERE folder = ? AND uid = ?'),
    setBody: db.prepare('UPDATE messages SET raw_path = ? WHERE id = ?'),
    setFlags: db.prepare('UPDATE messages SET flags = ? WHERE folder = ? AND uid = ?'),
    del: db.prepare('DELETE FROM messages WHERE id = ?'),
    ftsDel: db.prepare('DELETE FROM search WHERE rowid = ?'),
    ftsPut: db.prepare('INSERT INTO search (rowid, subject, sender, recipients, body) VALUES (?, ?, ?, ?, ?)'),
    withFile: db.prepare('SELECT id, folder, uid, raw_path FROM messages WHERE raw_path IS NOT NULL'),
    clearBody: db.prepare('UPDATE messages SET raw_path = NULL WHERE id = ?'),
    find: db.prepare(`SELECT m.folder, m.uid, m.subject, m.sender FROM search JOIN messages m ON m.id = search.rowid
      WHERE search MATCH ? ORDER BY m.date DESC LIMIT ?`),
    counts: db.prepare(`SELECT (SELECT COUNT(*) FROM folders) AS folders, COUNT(*) AS messages,
      COUNT(raw_path) AS bodies FROM messages`),
  }

  const bodyPath = (folder, uid) => path.join(mailDir, folderKey(folder), `${uid}.eml`)

  const inTransaction = (fn) => {
    db.exec('BEGIN')
    try { const out = fn(); db.exec('COMMIT'); return out } catch (e) { db.exec('ROLLBACK'); throw e }
  }

  const dropFile = (p) => { try { fs.rmSync(p, { force: true }) } catch { return undefined } }
  const sizeOrZero = (p) => { try { return fs.statSync(p).size } catch { return 0 } }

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

  return {
    dir,
    close: () => db.close(),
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
          q.putMessage.run({
            folder, uid: r.uid, flags: JSON.stringify(r.flags || []), date: r.date || null, size: r.size || 0,
            message_id: r.messageId || null, subject: r.subject || '', sender: r.from || '', recipients: r.to || '',
            has_attachment: r.hasAttachment ? 1 : 0,
          })
        }
      })
    },
    uids: (folder) => q.uids.all(folder).map((r) => r.uid),
    message: (folder, uid) => q.one.get(folder, uid) || null,
    setFlags: (folder, uid, flags) => q.setFlags.run(JSON.stringify(flags), folder, uid),
    missingBodies: (folder, limit) => q.missing.all(folder, limit).map((r) => r.uid),
    bodyPath,
    saveBody(folder, uid, buffer, text = '') {
      const m = q.one.get(folder, uid)
      if (!m) return false
      const target = bodyPath(folder, uid)
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`
      fs.writeFileSync(tmp, buffer, { mode: 0o600 })
      fs.renameSync(tmp, target)
      inTransaction(() => {
        q.setBody.run(target, m.id)
        q.ftsDel.run(m.id)
        q.ftsPut.run(m.id, m.subject || '', m.sender || '', m.recipients || '', String(text).slice(0, FTS_TEXT_LIMIT))
      })
      return true
    },
    removeUids: removeRows,
    resetFolder(folder, uidvalidity) {
      removeRows(folder, q.uids.all(folder).map((r) => r.uid))
      const cur = q.getFolder.get(folder) || {}
      q.putFolder.run({ path: folder, delimiter: cur.delimiter ?? null, special_use: cur.special_use ?? null,
        uidvalidity, uidnext: null, highestmodseq: null, synced_at: null })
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
        else { q.clearBody.run(m.id); q.ftsDel.run(m.id); requeued++ }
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
      let bytes = 0
      for (const m of q.withFile.all()) bytes += sizeOrZero(m.raw_path)
      return { folders: c.folders, messages: c.messages, bodies: c.bodies, bytes }
    },
  }
}
