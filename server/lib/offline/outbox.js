import { MailActionError, MessageNotFoundError } from '../removal.js'
import { runFlags, runMove, runDelete } from '../mailOps.js'
import { isUnreachable } from './read.js'
import { isDavOp } from './davOps.js'
import { isFolderOp, runFolderOp, undoFolderOp } from './folderOps.js'
import { isDraftOp, runDraftOp } from './draftOps.js'
import { isSendOp, runSendOp, isSendWaiting } from './sendOps.js'
import { isSmtpLocked } from '../credentialLocks.js'

const GONE = 'The message is no longer on the server'

function run(client, op, acct, store) {
  if (isFolderOp(op)) return runFolderOp(client, op)
  if (isDraftOp(op)) return runDraftOp(client, op, store)
  if (isSendOp(op)) return runSendOp(acct, op, store)
  const base = { uid: op.uid, uidvalidity: op.uidvalidity }
  if (op.kind === 'flags') return runFlags(client, { folder: op.folder, add: op.payload.add, remove: op.payload.remove, ...base })
  if (op.kind === 'move') return runMove(client, { from: op.folder, to: op.payload.to, special: op.payload.special, ...base })
  if (op.kind === 'delete') return runDelete(client, { folder: op.folder, ...base })
  throw new MailActionError(`Unknown change: ${op.kind}`)
}

export async function flushOutbox({ client, store, acct, shouldStop = () => false }) {
  let done = 0
  let failed = 0
  for (const op of store.pending().filter((o) => !isDavOp(o))) {
    if (shouldStop()) break
    if (isDraftOp(op) && !store.hasPendingOp(op.id)) continue
    if (isSendOp(op) && isSmtpLocked(acct)) continue
    try {
      await run(client, op, acct, store)
      store.completeOp(op.id)
      done++
    } catch (err) {
      if (isSendWaiting(err)) {
        store.noteAttempt(op.id, err.message)
        continue
      }
      if (!isSendOp(op) && isUnreachable(err)) {
        store.noteAttempt(op.id, err.message)
        throw err
      }
      if (err instanceof MessageNotFoundError && op.kind !== 'flags') {
        store.completeOp(op.id)
        done++
      } else {
        if (isFolderOp(op)) undoFolderOp(store, op)
        store.failOp(op.id, err instanceof MessageNotFoundError ? GONE : (err && err.message) || 'The change could not be applied')
        failed++
      }
    }
  }
  return { done, failed }
}
