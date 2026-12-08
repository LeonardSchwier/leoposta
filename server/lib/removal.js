export class MailActionError extends Error {}

export const DEFAULT_TRASH_NAME = 'Trash'

const selectable = (m) => !(m.flags && m.flags.has && m.flags.has('\\Noselect'))

export async function findSpecialUsePath(client, specialUse, defaultName) {
  const mailboxes = (await client.list()).filter(selectable)
  const flagged = mailboxes.find((m) => m.specialUse === specialUse)
  if (flagged) return flagged.path
  const want = String(defaultName).toLowerCase()
  const named = mailboxes.find((m) => String(m.path).toLowerCase() === want)
    || mailboxes.find((m) => m.delimiter && String(m.path).toLowerCase() === `inbox${m.delimiter}${want}`)
  return named ? named.path : null
}

export async function ensureSpecialUsePath(client, specialUse, defaultName) {
  const found = await findSpecialUsePath(client, specialUse, defaultName)
  return found !== null ? found : createMailbox(client, defaultName)
}

async function createMailbox(client, defaultName) {
  try {
    const created = await client.mailboxCreate(defaultName)
    return (created && created.path) || defaultName
  } catch (err) {
    throw new MailActionError(
      `There is no ${defaultName} mailbox and it could not be created: ${(err && err.message) || err}`
    )
  }
}

export function findTrashPath(client) {
  return findSpecialUsePath(client, '\\Trash', DEFAULT_TRASH_NAME)
}

export const MOVE_TARGETS = {
  '\\Archive': 'Archive',
  '\\Junk': 'Junk',
  '\\Trash': DEFAULT_TRASH_NAME,
  '\\Inbox': 'INBOX'
}

export class MessageNotFoundError extends MailActionError {}

export async function requireMessage(client, uid) {
  const found = await client.fetchOne(String(uid), { uid: true }, { uid: true })
  if (!found) throw new MessageNotFoundError('message_not_found')
}

export function destinationUid(result, uid) {
  const to = result && result.uidMap instanceof Map ? result.uidMap.get(uid) : undefined
  return Number.isInteger(to) && to > 0 ? to : null
}

export function withUid(outcome, result, uid) {
  const to = destinationUid(result, uid)
  return to === null ? outcome : { ...outcome, uid: to }
}

export async function moveChecked(client, uid, destination) {
  const options = { uid: true }
  if (client.capabilities && client.capabilities.has('MOVE')) {
    const moved = await client.messageMove(uid, destination, options)
    if (!moved) throw new MailActionError(`The server refused to move the message to ${destination}`)
    return moved
  }
  const copied = await client.messageCopy(uid, destination, options)
  if (!copied) throw new MailActionError(`The server refused to copy the message to ${destination}`)
  const removed = await client.messageDelete(uid, options)
  if (!removed) {
    throw new MailActionError(`The message was copied to ${destination} but the original could not be removed`)
  }
  return copied
}

export async function removeMessage(client, mailbox, uid) {
  const trash = await findTrashPath(client)
  if (trash !== null && trash === mailbox) {
    const removed = await client.messageDelete(uid, { uid: true })
    if (!removed) throw new MailActionError('The server refused to delete the message')
    return { trashed: false, folder: mailbox }
  }

  const target = trash !== null ? trash : await createMailbox(client, DEFAULT_TRASH_NAME)
  const moved = await moveChecked(client, uid, target)
  return withUid({ trashed: true, folder: target }, moved, uid)
}

export function parseUid(raw) {
  return typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : null
}
