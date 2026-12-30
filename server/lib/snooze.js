import { randomUUID } from 'node:crypto'
import { findSpecialUsePath, ensureSpecialUsePath, destinationUid, moveChecked, requireMessage, MailActionError } from './removal.js'

export const SNOOZED = 'Snoozed'
const KEEP_MS = 30 * 86_400_000
const RETRY_MS = 5 * 60_000
export const MAX_REFUSALS = 5

export class SnoozeError extends Error {}

const snoozedPath = (client) => findSpecialUsePath(client, '\\Snoozed', SNOOZED)

async function inFolder(client, folder, fn) {
  const lock = await client.getMailboxLock(folder)
  try {
    return await fn(lock.path || folder)
  } finally {
    lock.release()
  }
}

const movedAway = (record, uids, validity) => !!record.moving
  && record.validity === String(validity) && !uids.includes(record.snoozedUid)

const gaveUp = (record) => Number(record.refusals >= MAX_REFUSALS)

export function assignCopies(records, uids, validity) {
  const free = new Set([...uids].sort((a, b) => a - b))
  const held = new Map()
  const unbound = []
  for (const record of records) {
    const trusted = !record.validity || record.validity === String(validity)
    if (trusted && free.delete(record.snoozedUid)) held.set(record.snoozedUid, record)
    else unbound.push(record)
  }
  const last = (record) => (movedAway(record, uids, validity) ? 2 : gaveUp(record))
  unbound.sort((a, b) => last(a) - last(b) || a.until - b.until)
  const rest = [...free]
  unbound.slice(0, rest.length).forEach((record, i) => held.set(rest[i], record))
  return held
}

async function copiesOf(client, messageId) {
  const candidates = await client.search({ header: { 'message-id': messageId } }, { uid: true })
  if (!candidates) throw new MailActionError('The server refused to search the Snoozed folder')
  const uids = []
  for (const uid of candidates) {
    const found = await client.fetchOne(String(uid), { uid: true, envelope: true }, { uid: true })
    if (found?.envelope?.messageId === messageId) uids.push(uid)
  }
  return uids
}

function holdings(client, messageId, uids, waiting) {
  return assignCopies(waiting.filter((r) => r.messageId === messageId), uids, client.mailbox.uidValidity)
}

async function heldCopies(client, messageId, waiting) {
  return holdings(client, messageId, await copiesOf(client, messageId), waiting)
}

export async function snoozedRecord(client, { folder, uid, waiting }) {
  if (folder !== await snoozedPath(client)) return null
  return inFolder(client, folder, async () => {
    const found = await client.fetchOne(String(uid), { uid: true, envelope: true }, { uid: true })
    const messageId = found?.envelope?.messageId
    if (!messageId) return null
    return (await heldCopies(client, messageId, waiting())).get(uid) ?? null
  })
}

export async function snoozeMessage(client, { folder, uid, until, account, book }) {
  const target = await ensureSpecialUsePath(client, '\\Snoozed', SNOOZED)
  return inFolder(client, folder, async (path) => {
    await requireMessage(client, uid)
    const found = await client.fetchOne(String(uid), { uid: true, envelope: true }, { uid: true })
    const messageId = found?.envelope?.messageId
    if (!messageId) throw new SnoozeError('This message has no Message-ID, so it cannot be snoozed.')
    const inSnoozed = path === target
    if (inSnoozed) {
      const held = await heldCopies(client, messageId, book.waiting())
      const validity = String(client.mailbox.uidValidity ?? '')
      for (const [copy, record] of held) book.update(record.id, { snoozedUid: copy, validity })
      const current = held.get(uid)
      if (current) {
        const schedule = { until, refusals: 0, moving: false }
        book.update(current.id, schedule)
        return { record: { ...current, ...schedule }, moved: false }
      }
    }
    const record = { id: randomUUID(), accountId: account.id, accountEmail: account.email, messageId, subject: found.envelope.subject || '', folder: inSnoozed ? 'INBOX' : path, until }
    book.remember({ ...record })
    const result = inSnoozed ? null : await moveChecked(client, uid, target)
    const snoozedUid = inSnoozed ? uid : destinationUid(result, uid)
    const validity = String((inSnoozed ? client.mailbox : result)?.uidValidity ?? '')
    if (snoozedUid) book.update(record.id, { snoozedUid, validity })
    return { record, moved: !inSnoozed }
  })
}

export async function wakeRecord(client, record, waiting = [record], claim = () => {}) {
  const source = await snoozedPath(client)
  if (source === null) return 'gone'
  const paths = new Set((await client.list()).map((m) => m.path))
  const target = paths.has(record.folder) ? record.folder : 'INBOX'
  return inFolder(client, source, async () => {
    const uids = await copiesOf(client, record.messageId)
    const held = holdings(client, record.messageId, uids, waiting)
    const uid = [...held].find(([, holder]) => holder === record)?.[0]
    if (uid === undefined) return movedAway(record, uids, client.mailbox.uidValidity) ? 'woken' : 'gone'
    if ((await client.messageFlagsRemove(String(uid), ['\\Seen'], { uid: true })) === false) {
      throw new MailActionError('The server refused to mark the message unread')
    }
    claim({ snoozedUid: uid, validity: String(client.mailbox.uidValidity), moving: true })
    try {
      await moveChecked(client, uid, target)
    } catch (err) {
      const stayed = await copiesOf(client, record.messageId).then((left) => left.includes(uid), () => false)
      if (stayed) claim({ moving: false })
      throw err
    }
    return 'woken'
  })
}

export const matchesAccount = (record, account) => record.accountId === account.id
  || (!!record.accountEmail && record.accountEmail.toLowerCase() === String(account.email).toLowerCase())

export function createSnoozer({ records, replace, accounts, isLocked, run, isRefusal = (err) => err instanceof MailActionError, log = console.error }) {
  const busy = new Set()
  const retryAt = new Map()
  const turns = new Map()

  function inTurn(key, task) {
    const result = (turns.get(key) ?? Promise.resolve()).then(task)
    turns.set(key, result.catch(() => {}))
    return result
  }

  const update = (id, patch) => replace(records().map((r) => (r.id === id ? { ...r, ...patch } : r)))
  const remove = (id) => replace(records().filter((r) => r.id !== id))

  async function wake(id, now, { onlyDue = false } = {}) {
    const record = records().find((r) => r.id === id && r.wokenAt === undefined)
    if (!record) return 'gone'
    if (busy.has(id)) return 'busy'
    const account = accounts().find((a) => matchesAccount(record, a))
    if (!account) return 'no-account'
    if (isLocked(account)) return 'locked'
    busy.add(id)
    try {
      return await inTurn(account.id, () => run(account, async (client) => {
        const current = records().find((r) => r.id === id && r.wokenAt === undefined)
        if (!current || (onlyDue && current.until > now)) return 'later'
        const waiting = records().filter((r) => r.wokenAt === undefined && matchesAccount(r, account))
        const outcome = await wakeRecord(client, current, waiting, (patch) => update(id, patch))
        if (outcome === 'woken') update(id, { wokenAt: now })
        else remove(id)
        return outcome
      }))
    } catch (err) {
      log(`[snooze] waking a message failed: ${err?.message}`)
      if (isRefusal(err)) update(id, { refusals: (record.refusals || 0) + 1 })
      throw err
    } finally {
      busy.delete(id)
    }
  }

  async function wakeAccount(account, due, now) {
    for (const record of due) {
      try {
        await wake(record.id, now, { onlyDue: true })
      } catch {
        retryAt.set(account, now + RETRY_MS)
        return
      }
    }
  }

  async function tick(now = Date.now()) {
    const spent = (r) => (r.wokenAt !== undefined ? now - r.wokenAt > KEEP_MS : now - r.until > KEEP_MS && !accounts().some((a) => matchesAccount(r, a)))
    if (records().some(spent)) replace(records().filter((r) => !spent(r)))
    const due = records().filter((r) => r.wokenAt === undefined && r.until <= now && !(r.refusals >= MAX_REFUSALS))
    const byAccount = Map.groupBy(due, (r) => r.accountId)
    await Promise.all([...byAccount].filter(([account]) => !(retryAt.get(account) > now)).map(([account, list]) => wakeAccount(account, list, now)))
  }

  return { tick, wake, update }
}
