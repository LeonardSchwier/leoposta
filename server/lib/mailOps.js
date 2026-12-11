import { changeFlags } from './flags.js'
import {
  MailActionError, MOVE_TARGETS, ensureSpecialUsePath, moveChecked, withUid, removeMessage, requireMessage
} from './removal.js'

async function inFolder(client, folder, fn) {
  const lock = await client.getMailboxLock(folder)
  try {
    return await fn(lock)
  } finally {
    lock.release()
  }
}

export function runFlags(client, { folder, uid, add = [], remove = [] }) {
  return inFolder(client, folder, async () => {
    await requireMessage(client, uid)
    await changeFlags(client, uid, { add, remove })
    return {}
  })
}

export function runMove(client, { from, uid, to, special }) {
  return inFolder(client, from, async (lock) => {
    await requireMessage(client, uid)
    const target = special === '\\Inbox' ? 'INBOX'
      : special !== undefined ? await ensureSpecialUsePath(client, special, MOVE_TARGETS[special])
      : to
    if (target === (lock.path || from)) throw new MailActionError(`The message is already in ${target}`)
    const moved = await moveChecked(client, uid, target)
    return withUid({ folder: target }, moved, uid)
  })
}

export function runDelete(client, { folder, uid }) {
  return inFolder(client, folder, async (lock) => {
    await requireMessage(client, uid)
    return removeMessage(client, lock.path || folder, uid)
  })
}
