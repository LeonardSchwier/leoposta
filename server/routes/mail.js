import { Router } from 'express'
import { state, resolveAccount, saveRuleCursors } from '../lib/state.js'
import { getPoolFor } from '../lib/imap.js'
import { normalizeFlags } from '../lib/address.js'
import { messageRange } from '../lib/mailRange.js'
import { decryptFile, decryptedFileInfo } from '../lib/pgp.js'
import { findPayload, readPayload } from '../lib/protectedMail.js'
import { runRulesOnNewMail } from '../lib/rules.js'
import { MailActionError, MessageNotFoundError, MOVE_TARGETS, parseUid } from '../lib/removal.js'
import { addSnippets } from '../lib/snippet.js'
import { mailWith, addressList } from '../lib/contactMail.js'
import { conversationOf } from '../lib/conversation.js'
import { listEntry, LIST_QUERY } from '../lib/messageEntry.js'
import { messageView, headOfFetch } from '../lib/messageView.js'
import { offline } from '../lib/offline/index.js'
import { runFlags, runMove, runDelete } from '../lib/mailOps.js'
import { isUnreachable, copyList, copyMessage, copyHeaders, copySource, copyFolders, copySearch, markSeenInCopy } from '../lib/offline/read.js'
import { deleteFolder } from '../lib/folderOps.js'
import { matchesAccount } from '../lib/snooze.js'
import { queueFolderCreate, queueFolderRename, queueFolderDelete } from '../lib/offline/folderOps.js'
import { parseFlagList } from '../lib/flags.js'
import {
  childPath,
  folderParam,
  imapErrorText,
  INVALID_FOLDER,
  isImapRefusal,
  toFolderEntry
} from '../lib/folders.js'
import {
  attachmentAt,
  isEncryptedFile,
  contentDispositionHeader,
  parseMessageSource,
  safeContentType,
  safeFilename
} from '../lib/attachments.js'

const router = Router()

function asOutcome(err) {
  if (err instanceof MessageNotFoundError) return { status: 404, error: 'message_not_found' }
  if (err instanceof MailActionError) return { status: 500, error: err.message }
  throw err
}
async function fromCopy(req, res, err, answer) {
  if (!isUnreachable(err)) return false
  const acct = resolveAccount(req)
  if (!acct) return false
  const out = await offline.withCopy(acct, answer).catch(() => undefined)
  if (out === undefined || out === null) return false
  if (out.error) res.status(out.status || 500).json({ error: out.error, ...(out.code ? { code: out.code } : {}) })
  else res.json(out)
  return true
}

async function queueFolder(req, res, err, queue) {
  if (!isUnreachable(err)) return false
  const acct = resolveAccount(req)
  if (!acct) return false
  const queued = await offline.withCopy(acct, queue).catch(() => null)
  if (!queued) return false
  res.json({ success: true, queued: true, ...queued })
  return true
}

async function queueOffline(req, res, err) {
  const change = req.queuedChange
  if (!change || !isUnreachable(err)) return false
  const acct = resolveAccount(req)
  if (!acct) return false
  const queued = await offline.withCopy(acct, (store) => {
    if (!store.getFolder(change.folder) || !store.message(change.folder, change.uid)) return null
    store.transaction(() => {
      change.local(store)
      store.enqueue({ kind: change.kind, folder: change.folder, uid: change.uid, payload: change.payload })
    })
    return { success: true, queued: true }
  }).catch(() => null)
  if (!queued) return false
  res.json(queued)
  return true
}

const answer = (res, outcome, ok) =>
  outcome.error ? res.status(outcome.status || 500).json({ error: outcome.error }) : res.json(ok)

router.get('/messages', async (req, res) => {
  try {
    const { limit = 100, offset = 0 } = req.query
    const ascending = req.query.order === 'asc'
    const folder = folderParam(req.query.folder)
    if (folder === null) return res.status(400).json({ error: INVALID_FOLDER })
    const limitN = Math.min(Math.max(1, Number(limit) || 100), 200)
    const offsetN = Math.max(0, Number(offset) || 0)
    req.copyAnswer = (store) => copyList(store, { folder, limit: limitN, offset: offsetN, ascending })

    const acct = resolveAccount(req)
    if (!acct) {
      return res.json({ messages: [], unreadCount: 0 })
    }
    const pool = getPoolFor(acct)

    await pool.run(async (client) => {
      const lock = await client.getMailboxLock(folder)
      try {
        let ruleActions = 0
        if (String(lock.path || folder).toUpperCase() === 'INBOX') {
          const done = await runRulesOnNewMail(client, {
            key: String(acct.email).toLowerCase(), rules: state.rules,
            cursors: state.ruleCursors, save: saveRuleCursors,
            skip: (messageId) => state.snoozed.some((r) => r.wokenAt !== undefined && r.messageId === messageId && matchesAccount(r, acct))
          })
          ruleActions = done.length
        }
        const mailbox = client.mailbox
        const exists = mailbox.exists || 0
        const unreadCount = (mailbox.unseen != null) ? mailbox.unseen
                        : (mailbox.exists && mailbox.seen != null) ? Math.max(0, mailbox.exists - mailbox.seen)
                        : (mailbox.recent || 0)
        const range = messageRange(exists, limitN, offsetN, ascending)
        if (range.empty) {
          res.json({ messages: [], unreadCount, ruleActions, total: exists })
          return
        }
        const end = range.end
        const start = range.start

        const messages = []
        const seen = new Set()
        const previews = []
        const result = client.fetch(`${start}:${end}`, LIST_QUERY, { op: 'FETCH' })

        for await (const msg of result) {
          const { entry } = listEntry(msg, folder)
          if (seen.has(entry.id)) continue
          seen.add(entry.id)
          messages.push(entry)
          previews.push({ entry, uid: msg.uid, bodyStructure: msg.bodyStructure })
        }
        await addSnippets(client, previews)

        messages.sort((a, b) => (ascending ? 1 : -1) * (new Date(a.date) - new Date(b.date)))
        res.json({ messages, unreadCount, ruleActions, total: exists })
      } finally {
        lock.release()
      }
    })
  } catch (err) {
    if (await fromCopy(req, res, err, req.copyAnswer || (() => null))) return
    console.error('Error fetching messages:', err)
    res.status(500).json({ error: err.message })
  }
})

router.get('/message/:id', async (req, res) => {
  try {
    const uid = parseUid(req.params.id)
    if (uid === null) return res.status(400).json({ error: 'invalid message id' })
    const folder = folderParam(req.query.folder)
    if (folder === null) return res.status(400).json({ error: INVALID_FOLDER })

    const acct = resolveAccount(req)
    if (!acct) {
      return res.status(404).json({ error: 'No account configured' })
    }
    const pool = getPoolFor(acct)
    req.copyAnswer = async (store) => {
      const view = await copyMessage(store, { folder, uid, acct })
      if (!view.error && markSeenInCopy(store, folder, uid)) view.flags = [...view.flags, '\\Seen']
      return view
    }

    const fetched = await pool.run(async (client) => {
      const lock = await client.getMailboxLock(folder)
      try {
        const msg = await client.fetchOne(String(uid), {
          uid: true, internalDate: true, flags: true, envelope: true,
          bodyStructure: true, source: true
        }, { uid: true })
        if (!msg) return { status: 404, error: 'message_not_found' }
        const flags = normalizeFlags(msg.flags)
        if (!flags.includes('\\Seen') && !flags.includes('Seen')) {
          try {
            if (await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true })) flags.push('\\Seen')
          } catch (e) { }
        }
        return { msg, flags }
      } finally {
        lock.release()
      }
    })
    if (fetched.error) return res.status(fetched.status).json({ error: fetched.error })
    const { msg, flags } = fetched
    res.json(await messageView({ head: headOfFetch(msg), source: msg.source, flags, acct, folder, uid }))
  } catch (err) {
    if (await fromCopy(req, res, err, req.copyAnswer || (() => null))) return
    console.error('Error fetching message:', err)
    res.status(500).json({ error: err.message })
  }
})

router.get('/message/:id/thread', async (req, res) => {
  try {
    const uid = parseUid(req.params.id)
    if (uid === null) return res.status(400).json({ error: 'invalid message id' })
    const folder = folderParam(req.query.folder)
    if (folder === null) return res.status(400).json({ error: INVALID_FOLDER })
    const acct = resolveAccount(req)
    if (!acct) return res.status(404).json({ error: 'No account configured' })
    const pool = getPoolFor(acct)
    let gone = false
    res.on('close', () => { gone = true })
    const thread = await conversationOf((fn, retry) => pool.run(fn, retry), { folder, uid }, () => gone)
    if (!thread) return res.status(404).json({ error: 'message_not_found' })
    res.json(thread)
  } catch (err) {
    if (isUnreachable(err)) return res.status(503).json({ error: 'The conversation needs the mail server, which cannot be reached.' })
    console.error('Error reading a conversation:', err)
    res.status(500).json({ error: err.message })
  }
})

const MAX_HEADER_BYTES = 256 * 1024

router.get('/message/:id/headers', async (req, res) => {
  try {
    const uid = parseUid(req.params.id)
    if (uid === null) return res.status(400).json({ error: 'invalid message id' })
    const folder = folderParam(req.query.folder)
    if (folder === null) return res.status(400).json({ error: INVALID_FOLDER })
    const acct = resolveAccount(req)
    if (!acct) return res.status(404).json({ error: 'No account configured' })
    req.copyAnswer = (store) => copyHeaders(store, folder, uid)
    const raw = await getPoolFor(acct).run(async (client) => {
      const lock = await client.getMailboxLock(folder)
      try {
        const msg = await client.fetchOne(String(uid), { headers: true }, { uid: true })
        return msg && Buffer.isBuffer(msg.headers) ? msg.headers : null
      } finally {
        lock.release()
      }
    })
    if (!raw) return res.status(404).json({ error: 'message_not_found' })
    res.json({ headers: raw.subarray(0, MAX_HEADER_BYTES).toString('utf-8'), truncated: raw.length > MAX_HEADER_BYTES })
  } catch (err) {
    if (await fromCopy(req, res, err, req.copyAnswer || (() => null))) return
    console.error('Error reading message headers:', err)
    res.status(500).json({ error: err.message })
  }
})

router.get('/folders', async (req, res) => {
  try {
    const acct = resolveAccount(req)
    if (!acct) {
      return res.json({ folders: [] })
    }
    const pool = getPoolFor(acct)
    req.copyAnswer = (store) => ({ folders: copyFolders(store), offline: true })

    const folders = await pool.run(async (client) => {
      const mailboxes = await client.list({ statusQuery: { messages: true, unseen: true } })
      return mailboxes.map(toFolderEntry)
    })
    res.json({ folders })
  } catch (err) {
    if (await fromCopy(req, res, err, req.copyAnswer || (() => null))) return
    console.error('Error listing folders:', err)
    res.status(500).json({ error: err.message })
  }
})

export function searchCriteria(q) {
  return { or: [{ subject: q }, { from: q }, { to: q }, { body: q }] }
}

router.get('/search', async (req, res) => {
  try {
    const { q, limit = 50 } = req.query
    const ascending = req.query.order === 'asc'
    const folder = folderParam(req.query.folder)
    if (folder === null) return res.status(400).json({ error: INVALID_FOLDER })

    const acct = resolveAccount(req)
    if (!acct || !q) {
      return res.json({ messages: [], total: 0 })
    }
    const pool = getPoolFor(acct)
    req.copyAnswer = (store) => copySearch(store, { folder, ascending, q: String(q), limit: Math.min(Math.max(1, Number(limit) || 50), 200) })

    await pool.run(async (client) => {
      const lock = await client.getMailboxLock(folder)
      try {
        const found = await client.search(searchCriteria(String(q)), { uid: true })
        const searchUids = Array.isArray(found) ? found : []

        if (searchUids.length === 0) {
          return res.json({ messages: [], total: 0 })
        }

        const limitN = Math.min(Math.max(1, Number(limit) || 50), 200)
        const ordered = [...searchUids].sort((a, b) => a - b)
        const resultUids = ascending ? ordered.slice(0, limitN) : ordered.slice(-limitN)
        const result = client.fetch(resultUids, LIST_QUERY, { op: 'FETCH', uid: true })

        const messages = []
        const previews = []
        for await (const msg of result) {
          const { entry } = listEntry(msg, folder)
          messages.push(entry)
          previews.push({ entry, uid: msg.uid, bodyStructure: msg.bodyStructure })
        }
        await addSnippets(client, previews)

        messages.sort((a, b) => (ascending ? 1 : -1) * (new Date(a.date) - new Date(b.date)))
        res.json({ messages, total: searchUids.length })
      } finally {
        lock.release()
      }
    })
  } catch (err) {
    if (await fromCopy(req, res, err, req.copyAnswer || (() => null))) return
    console.error('Error searching:', err)
    res.status(500).json({ error: err.message })
  }
})

router.get('/contact-mail', async (req, res) => {
  try {
    const addresses = addressList(req.query.address)
    if (!addresses) return res.status(400).json({ error: 'address must be one to ten e-mail addresses' })
    const acct = resolveAccount(req)
    if (!acct) return res.json({ messages: [], total: 0, failed: [] })
    const pool = getPoolFor(acct)
    let gone = false
    res.on('close', () => { gone = true })
    res.json(await mailWith((fn, retry) => pool.run(fn, retry), addresses, () => gone))
  } catch (err) {
    if (isUnreachable(err)) return res.status(503).json({ error: 'Searching all folders needs the mail server, which cannot be reached.' })
    console.error('Error searching the mail of a contact:', err)
    res.status(500).json({ error: err.message })
  }
})

router.post('/message/:id/flags', async (req, res) => {
  try {
    const uid = parseUid(req.params.id)
    if (uid === null) return res.status(400).json({ error: 'invalid message id' })
    const { folder = 'INBOX' } = req.body || {}
    const add = parseFlagList(req.body?.add)
    const remove = parseFlagList(req.body?.remove)
    if (add === null || remove === null || typeof folder !== 'string' || !folder) {
      return res.status(400).json({ error: 'invalid flags or folder' })
    }
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    if (add.length === 0 && remove.length === 0) return res.json({ success: true })
    const pool = getPoolFor(acct)

    req.queuedChange = { kind: 'flags', folder, uid, payload: { add, remove }, local: (store) => store.applyFlags(folder, uid, add, remove) }
    const outcome = await pool.run((client) => runFlags(client, { folder, uid, add, remove }).catch(asOutcome))
    answer(res, outcome, { success: true })
  } catch (err) {
    if (await queueOffline(req, res, err)) return
    console.error('Error updating flags:', err)
    res.status(500).json({ error: err.message })
  }
})

router.delete('/message/:id', async (req, res) => {
  try {
    const uid = parseUid(req.params.id)
    if (uid === null) return res.status(400).json({ error: 'invalid message id' })
    const folder = folderParam(req.query.folder)
    if (folder === null) return res.status(400).json({ error: INVALID_FOLDER })
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    const pool = getPoolFor(acct)

    req.queuedChange = { kind: 'delete', folder, uid, payload: {}, local: (store) => store.removeUids(folder, [uid]) }
    const outcome = await pool.run((client) => runDelete(client, { folder, uid }).catch(asOutcome))
    answer(res, outcome, { success: true, ...outcome })
  } catch (err) {
    if (await queueOffline(req, res, err)) return
    console.error('Error deleting message:', err)
    res.status(500).json({ error: err.message })
  }
})

router.post('/message/:id/move', async (req, res) => {
  try {
    const uid = parseUid(req.params.id)
    if (uid === null) return res.status(400).json({ error: 'invalid message id' })
    const body = req.body || {}
    const from = folderParam(body.from)
    const special = body.toSpecialUse
    if (special !== undefined && !Object.hasOwn(MOVE_TARGETS, special)) {
      return res.status(400).json({ error: `toSpecialUse must be one of ${Object.keys(MOVE_TARGETS).join(', ')}` })
    }
    const to = special !== undefined ? '' : folderParam(body.to, null)
    if (from === null || to === null) return res.status(400).json({ error: `from/to: ${INVALID_FOLDER}` })
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    const pool = getPoolFor(acct)

    req.queuedChange = { kind: 'move', folder: from, uid, payload: special !== undefined ? { special } : { to }, local: (store) => store.removeUids(from, [uid]) }
    const outcome = await pool.run((client) => runMove(client, { from, uid, to, special }).catch(asOutcome))
    answer(res, outcome, { success: true, folder: outcome.folder, ...(outcome.uid ? { uid: outcome.uid } : {}) })
  } catch (err) {
    if (await queueOffline(req, res, err)) return
    console.error('Error moving message:', err)
    res.status(500).json({ error: err.message })
  }
})

async function folderOp(pool, fn) {
  return pool.run(async (client) => {
    try {
      return { result: await fn(client) }
    } catch (err) {
      if (isImapRefusal(err)) return { error: imapErrorText(err) }
      throw err
    }
  })
}

const nonBlank = (v) => typeof v === 'string' && v.trim() !== ''

router.post('/folder', async (req, res) => {
  try {
    const { name, parentId } = req.body || {}
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    if (!nonBlank(name) || (parentId != null && parentId !== '' && !nonBlank(parentId))) {
      return res.status(400).json({ error: 'name required' })
    }
    const pool = getPoolFor(acct)

    const out = await folderOp(pool, async (client) => {
      let p = name.trim()
      if (parentId) {
        const parent = (await client.list()).find((mb) => mb.path === parentId)
        p = childPath(parentId, parent?.delimiter, p)
      }
      const created = await client.mailboxCreate(p)
      return (created && created.path) || p
    })
    if (out.error) return res.status(500).json({ error: out.error })
    res.json({ success: true, path: out.result })
  } catch (err) {
    if (await queueFolder(req, res, err, (store) => {
      const path = queueFolderCreate(store, req.body)
      return path ? { path } : null
    })) return
    console.error('Error creating folder:', err)
    res.status(500).json({ error: err.message })
  }
})

router.post('/folder/rename', async (req, res) => {
  try {
    const { from, to, name } = req.body || {}
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    if (!nonBlank(from) || !(nonBlank(to) || nonBlank(name))) {
      return res.status(400).json({ error: 'from and name (or to) required' })
    }
    const pool = getPoolFor(acct)

    const out = await folderOp(pool, async (client) => {
      let target = nonBlank(to) ? to : null
      if (!target) {
        const mb = (await client.list()).find((m) => m.path === from)
        target = childPath(mb?.parentPath || '', mb?.delimiter, name.trim())
      }
      const renamed = await client.mailboxRename(from, target)
      return (renamed && renamed.newPath) || target
    })
    if (out.error) return res.status(500).json({ error: out.error })
    res.json({ success: true, path: out.result })
  } catch (err) {
    if (await queueFolder(req, res, err, (store) => {
      const path = queueFolderRename(store, { from: req.body.from, to: nonBlank(req.body.to) ? req.body.to : null, name: req.body.name })
      return path ? { path } : null
    })) return
    console.error('Error renaming folder:', err)
    res.status(500).json({ error: err.message })
  }
})

router.delete('/folder', async (req, res) => {
  try {
    const folderPath = folderParam(req.query.path, null)
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    if (!folderPath) return res.status(400).json({ error: 'path required' })
    if (folderPath.toUpperCase() === 'INBOX') return res.status(400).json({ error: 'INBOX cannot be deleted' })
    const pool = getPoolFor(acct)

    const out = await folderOp(pool, (client) => deleteFolder(client, folderPath))
    if (out.error) return res.status(500).json({ error: out.error })
    res.json({ success: true })
  } catch (err) {
    if (await queueFolder(req, res, err, (store) => (queueFolderDelete(store, { path: req.query.path }) ? {} : null))) return
    console.error('Error deleting folder:', err)
    res.status(500).json({ error: err.message })
  }
})

export async function attachmentSource(req, { requireLive = false } = {}) {
  const uid = parseUid(req.params.id)
  const folder = req.query.folder === undefined ? 'INBOX' : req.query.folder
  if (uid === null || typeof folder !== 'string' || !folder) {
    return { status: 400, error: 'invalid message id or folder' }
  }
  const acct = resolveAccount(req)
  if (!acct) return { status: 404, error: 'No account configured' }
  let fetched
  try {
    fetched = await getPoolFor(acct).run(async (client) => {
      const lock = await client.getMailboxLock(folder)
      try {
        const msg = await client.fetchOne(uid, { source: true }, { uid: true })
        if (!msg || !msg.source) return { status: 404, error: 'message_not_found' }
        return { source: msg.source }
      } finally {
        lock.release()
      }
    })
  } catch (err) {
    if (!isUnreachable(err)) throw err
    if (requireLive) return { status: 503, code: 'invitation_offline', error: 'Reconnect to the mail server and reopen this invitation to respond.' }
    const source = await offline.withCopy(acct, (store) => copySource(store, folder, uid)).catch(() => null)
    if (!source) throw err
    fetched = { source, offline: true }
  }
  if (fetched.error) return fetched
  return { acct, offline: fetched.offline === true, source: fetched.source, parsed: await parseMessageSource(fetched.source) }
}

export async function findAttachment(parsed, attachmentId, acct, source) {
  const pgpMatch = /^pgp-(\d{1,4})$/.exec(String(attachmentId))
  let att
  if (pgpMatch) {
    const payload = findPayload(parsed, source)
    const r = payload ? await readPayload(payload, acct) : null
    if (r && r.encrypted && !r.decrypted) return { status: 423, error: r.kind === 'smime' || r.error === 'pgp_locked' ? r.error : 'pgp_decrypt_failed' }
    const i = Number(pgpMatch[1])
    att = r && r.parts && r.parts[i] ? { ...r.attachments[i], content: r.parts[i] } : null
  } else {
    att = attachmentAt(parsed.attachments, attachmentId)
  }
  return att ? { att } : { status: 404, error: 'attachment_not_found' }
}

function sendAttachment(res, { filename, contentType, content }) {
  res.set({
    'Content-Type': safeContentType(contentType),
    'Content-Disposition': contentDispositionHeader(filename),
    'Content-Length': String(content.length),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cache-Control': 'private, no-store'
  })
  res.end(content)
}

function attachmentError(res, label, err) {
  console.error(label, err)
  if (!res.headersSent) res.status(500).json({ error: err.message })
}

router.get('/message/:id/attachment/:attachmentId', async (req, res) => {
  try {
    const src = await attachmentSource(req)
    if (src.error) return res.status(src.status).json({ error: src.error })
    const found = await findAttachment(src.parsed, req.params.attachmentId, src.acct, src.source)
    if (found.error) return res.status(found.status).json({ error: found.error })
    sendAttachment(res, found.att)
  } catch (err) {
    attachmentError(res, 'Error downloading attachment:', err)
  }
})

const DECRYPT_FILE_STATUS = { pgp_locked: 423, pgp_no_key: 409, pgp_gnupg_available: 409, pgp_wrong_key: 422, pgp_decrypt_failed: 422 }

async function decryptedAttachment(req) {
  const src = await attachmentSource(req)
  if (src.error) return src
  const found = await findAttachment(src.parsed, req.params.attachmentId, src.acct, src.source)
  if (found.error) return found
  if (!isEncryptedFile(found.att)) return { status: 400, error: 'not_encrypted' }
  const r = await decryptFile(found.att.content, src.acct)
  if (!r.decrypted) return { status: DECRYPT_FILE_STATUS[r.error] || 422, error: r.error, keyIds: r.keyIds, gnupgKey: r.gnupgKey }
  return { r, file: await decryptedFileInfo(found.att.filename, r.filename, r.data) }
}

const decryptError = (d) => ({ error: d.error, ...(d.keyIds ? { keyIds: d.keyIds } : {}), ...(d.gnupgKey ? { gnupgKey: d.gnupgKey } : {}) })

router.get('/message/:id/attachment/:attachmentId/decrypted', async (req, res) => {
  try {
    const d = await decryptedAttachment(req)
    if (d.error) return res.status(d.status).json(decryptError(d))
    if (req.query.part === undefined) {
      return sendAttachment(res, { filename: d.file.filename, contentType: d.file.contentType, content: d.file.data })
    }
    const part = attachmentAt(d.file.parts, req.query.part)
    if (!part) return res.status(404).json({ error: 'attachment_not_found' })
    sendAttachment(res, part)
  } catch (err) {
    attachmentError(res, 'Error decrypting attachment:', err)
  }
})

router.get('/message/:id/attachment/:attachmentId/decrypted/info', async (req, res) => {
  try {
    const d = await decryptedAttachment(req)
    if (d.error) return res.status(d.status).json(decryptError(d))
    res.set('Cache-Control', 'private, no-store')
    res.json({
      filename: safeFilename(d.file.filename),
      contentType: d.file.contentType,
      size: d.file.data.length,
      signed: d.r.signed,
      verified: d.r.verified,
      signer: d.r.signer,
      signerAddresses: d.r.signerAddresses || [],
      parts: d.file.parts.map((p, i) => ({ id: String(i), filename: safeFilename(p.filename), contentType: p.contentType, size: p.content.length }))
    })
  } catch (err) {
    attachmentError(res, 'Error decrypting attachment:', err)
  }
})

export default router
