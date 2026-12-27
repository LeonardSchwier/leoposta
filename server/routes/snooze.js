import { Router } from 'express'
import { state, resolveAccount, isMailLocked, saveSnoozed } from '../lib/state.js'
import { getPoolFor } from '../lib/imap.js'
import { folderParam, imapErrorText, isImapRefusal, INVALID_FOLDER } from '../lib/folders.js'
import { MailActionError, MessageNotFoundError, parseUid } from '../lib/removal.js'
import { waitingCopy, snoozeMessage, createSnoozer, matchesAccount, SnoozeError } from '../lib/snooze.js'

const router = Router()
const MAX_AHEAD_MS = 5 * 366 * 86_400_000

const replace = (next) => { state.snoozed = next; saveSnoozed() }
const waiting = (account) => state.snoozed.filter((r) => r.wokenAt === undefined && matchesAccount(r, account))

async function onServer(account, fn) {
  const out = await getPoolFor(account).run(async (client) => {
    try {
      return { result: await fn(client) }
    } catch (err) {
      if (err instanceof SnoozeError || err instanceof MailActionError || isImapRefusal(err)) return { error: err }
      throw err
    }
  })
  if (out.error) throw out.error
  return out.result
}

export const snoozer = createSnoozer({
  records: () => state.snoozed,
  replace,
  accounts: () => state.accounts,
  isLocked: isMailLocked,
  run: onServer,
  isRefusal: (err) => err instanceof MailActionError || isImapRefusal(err),
})

const bookFor = (account) => ({
  waiting: () => waiting(account),
  update: snoozer.update,
  remember: (record) => replace([...state.snoozed.filter((r) => !(r.wokenAt !== undefined && r.messageId === record.messageId && r.folder === record.folder && matchesAccount(r, account))), record]),
})

function fail(res, err) {
  if (err instanceof SnoozeError) return res.status(409).json({ error: err.message })
  if (err instanceof MessageNotFoundError) return res.status(404).json({ error: 'message_not_found' })
  if (err instanceof MailActionError || isImapRefusal(err)) return res.status(502).json({ error: imapErrorText(err) })
  console.error('[snooze] failed:', err?.message)
  return res.status(502).json({ error: 'The mail server cannot be reached.' })
}

const shown = ({ id, messageId, subject, folder, until }) => ({ id, messageId, subject, folder, until })

router.get('/snoozed', (req, res) => {
  const account = resolveAccount(req)
  if (!account) return res.status(400).json({ error: 'No account configured' })
  res.json({ snoozed: waiting(account).map(shown) })
})

async function recordFor(account, folder, uid) {
  return onServer(account, async (client) => {
    const lock = await client.getMailboxLock(folder)
    try {
      const found = await client.fetchOne(String(uid), { uid: true, envelope: true }, { uid: true })
      return waitingCopy(waiting(account), found?.envelope?.messageId, uid, client.mailbox.uidValidity) ?? null
    } finally {
      lock.release()
    }
  })
}

router.get('/message/:id/snooze', async (req, res) => {
  const uid = parseUid(req.params.id)
  const folder = folderParam(req.query.folder)
  if (uid === null || folder === null) return res.status(400).json({ error: 'invalid message' })
  const account = resolveAccount(req)
  if (!account) return res.status(400).json({ error: 'No account configured' })
  try {
    const record = await recordFor(account, folder, uid)
    res.json({ snoozed: record && shown(record) })
  } catch (err) {
    fail(res, err)
  }
})

router.post('/message/:id/snooze', async (req, res) => {
  const uid = parseUid(req.params.id)
  if (uid === null) return res.status(400).json({ error: 'invalid message id' })
  const folder = folderParam(req.body?.folder)
  if (folder === null) return res.status(400).json({ error: `folder: ${INVALID_FOLDER}` })
  const until = Date.parse(req.body?.until)
  const now = Date.now()
  if (!Number.isFinite(until) || until <= now || until > now + MAX_AHEAD_MS) return res.status(400).json({ error: 'Choose a time in the future.' })
  const account = resolveAccount(req)
  if (!account) return res.status(400).json({ error: 'No account configured' })
  try {
    const { record, moved } = await onServer(account, (client) => snoozeMessage(client, { folder, uid, until, account, book: bookFor(account) }))
    res.json({ success: true, snoozed: shown(record), moved })
  } catch (err) {
    fail(res, err)
  }
})

const NOT_WOKEN = {
  gone: 'This message is not in Snoozed any more.',
  busy: 'This message is being moved back already.',
  locked: 'The password of this account cannot be read. Enter it again under Accounts.',
}

router.post('/snoozed/:id/wake', async (req, res) => {
  const account = resolveAccount(req)
  const record = account && waiting(account).find((r) => r.id === req.params.id)
  if (!record) return res.status(404).json({ error: 'This message is not snoozed any more.' })
  try {
    const outcome = await snoozer.wake(record.id, Date.now())
    if (outcome !== 'woken') return res.status(409).json({ error: NOT_WOKEN[outcome] ?? NOT_WOKEN.gone })
    res.json({ success: true })
  } catch (err) {
    fail(res, err)
  }
})

export default router
