import { ensureDraftsPath, appendDraft, discardDraft, DEFAULT_DRAFTS_NAME } from '../drafts.js'
import { MailActionError } from '../removal.js'

export const isDraftOp = (op) => op.kind === 'draft-save'

const sameName = (p) => String(p).toLowerCase() === DEFAULT_DRAFTS_NAME.toLowerCase()

export function draftsFolderOf(store) {
  const list = store.folderList()
  const found = list.find((f) => f.specialUse === '\\Drafts') || list.find((f) => sameName(f.path))
  return found ? found.path : null
}

export function queueDraftSave(store, { source, replaceUid }) {
  const folder = draftsFolderOf(store) || DEFAULT_DRAFTS_NAME
  store.transaction(() => {
    if (replaceUid != null) store.removeUids(folder, [replaceUid])
    store.enqueue({
      kind: 'draft-save', folder, uid: 0,
      payload: { source: Buffer.from(source).toString('base64'), replaceUid: replaceUid ?? null }
    })
  })
  return folder
}

async function sameValidity(client, folder, uidvalidity) {
  if (uidvalidity == null) return false
  const lock = await client.getMailboxLock(folder)
  try {
    return Number(client.mailbox && client.mailbox.uidValidity) === Number(uidvalidity)
  } finally {
    lock.release()
  }
}

export async function runDraftOp(client, op) {
  const target = await ensureDraftsPath(client)
  const saved = await appendDraft(client, target, Buffer.from(op.payload.source, 'base64'))
  const old = op.payload.replaceUid
  if (old != null && old !== saved.uid) {
    try {
      if (await sameValidity(client, saved.folder, op.uidvalidity)) await discardDraft(client, saved.folder, old)
    } catch (err) {
      if (!(err instanceof MailActionError)) throw err
    }
  }
  return saved
}
