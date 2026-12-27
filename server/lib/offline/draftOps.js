import { ensureDraftsPath, appendDraft, discardDraft, DEFAULT_DRAFTS_NAME } from '../drafts.js'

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

export async function runDraftOp(client, op, store) {
  let saved = op.payload.saved
  if (!saved) {
    const target = await ensureDraftsPath(client)
    saved = await appendDraft(client, target, Buffer.from(op.payload.source, 'base64'))
  }
  const old = op.payload.replaceUid
  if (old != null && old !== saved.uid && saved.folder === op.folder && op.uidvalidity != null) {
    if (!op.payload.saved) store.setPayload(op.id, { ...op.payload, saved })
    await discardDraft(client, saved.folder, old, op.uidvalidity)
  }
  return saved
}
