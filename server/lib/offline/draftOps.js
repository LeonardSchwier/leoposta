import { ensureDraftsPath, appendDraft, discardDraft, discardEarlierSaves, DEFAULT_DRAFTS_NAME } from '../drafts.js'
import { messageIdOf, uidsWithMessageId } from '../messageIdSearch.js'

export const isDraftOp = (op) => op.kind === 'draft-save'

const sameName = (p) => String(p).toLowerCase() === DEFAULT_DRAFTS_NAME.toLowerCase()

export function draftsFolderOf(store) {
  const list = store.folderList()
  const found = list.find((f) => f.specialUse === '\\Drafts') || list.find((f) => sameName(f.path))
  return found ? found.path : null
}

export function queueDraftSave(store, { source, replaceUid, replaceSaves }) {
  const folder = draftsFolderOf(store) || DEFAULT_DRAFTS_NAME
  store.transaction(() => {
    if (replaceUid != null) store.removeUids(folder, [replaceUid])
    store.enqueue({
      kind: 'draft-save', folder, uid: 0,
      payload: { source: Buffer.from(source).toString('base64'), replaceUid: replaceUid ?? null, ...(replaceSaves?.length ? { replaceSaves } : {}) }
    })
  })
  return folder
}

export async function runDraftOp(client, op, store) {
  let saved = op.payload.saved
  if (!saved) {
    const target = await ensureDraftsPath(client)
    const source = Buffer.from(op.payload.source, 'base64')
    const id = messageIdOf(source)
    const [uid] = id ? await uidsWithMessageId(client, target, id) : []
    saved = uid ? { folder: target, uid } : await appendDraft(client, target, source)
  }
  if (op.payload.replaceSaves) {
    if (!op.payload.saved) store.setPayload(op.id, { ...op.payload, saved })
    await discardEarlierSaves(client, saved, op.payload.replaceSaves)
  }
  const old = op.payload.replaceUid
  if (old != null && old !== saved.uid && saved.folder === op.folder && op.uidvalidity != null) {
    if (!op.payload.saved) store.setPayload(op.id, { ...op.payload, saved })
    await discardDraft(client, saved.folder, old, op.uidvalidity)
  }
  return saved
}
