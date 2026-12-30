import { ensureDraftsPath, appendDraft, discardDraft, discardEarlierSaves, DEFAULT_DRAFTS_NAME } from '../drafts.js'
import { messageIdOf, uidsWithMessageId } from '../messageIdSearch.js'

export const isDraftOp = (op) => op.kind === 'draft-save' || op.kind === 'draft-discard'

const sameName = (p) => String(p).toLowerCase() === DEFAULT_DRAFTS_NAME.toLowerCase()

export function draftsFolderOf(store) {
  const list = store.folderList()
  const found = list.find((f) => f.specialUse === '\\Drafts') || list.find((f) => sameName(f.path))
  return found ? found.path : null
}

function removePendingSaves(store, saveIds, cleanup = false) {
  const ids = new Set(saveIds)
  const retired = new Set()
  for (const op of [...store.pending(), ...store.failedOps()]) {
    if (op.kind !== 'draft-save' || !ids.has(op.payload.saveId)) continue
    if (op.payload.replaceUid == null && !op.payload.replaceSaves?.length) store.completeOp(op.id)
    if (cleanup && !retired.has(op.payload.saveId)) {
      store.enqueue({ kind: 'draft-discard', folder: op.folder, uid: 0, payload: { saveId: op.payload.saveId } })
      retired.add(op.payload.saveId)
    }
  }
}

export function retireDraftSaves(store, saveIds) {
  store.transaction(() => removePendingSaves(store, saveIds, true))
}

export function queueDraftSave(store, { source, replaceUid, replaceSaves }) {
  const folder = draftsFolderOf(store) || DEFAULT_DRAFTS_NAME
  store.transaction(() => {
    if (replaceSaves?.length) removePendingSaves(store, replaceSaves)
    if (replaceUid != null) store.removeUids(folder, [replaceUid])
    store.enqueue({
      kind: 'draft-save', folder, uid: 0,
      payload: {
        source: Buffer.from(source).toString('base64'),
        saveId: messageIdOf(source).slice(1).split('@')[0],
        replaceUid: replaceUid ?? null,
        ...(replaceSaves?.length ? { replaceSaves } : {})
      }
    })
  })
  return folder
}

export function queueDraftDiscard(store, saveId) {
  const folder = draftsFolderOf(store) || DEFAULT_DRAFTS_NAME
  store.transaction(() => {
    removePendingSaves(store, [saveId])
    store.enqueue({ kind: 'draft-discard', folder, uid: 0, payload: { saveId } })
  })
}

export async function discardSave(client, saveId) {
  const folder = await ensureDraftsPath(client)
  const uids = await uidsWithMessageId(client, folder, '<' + saveId + '@')
  for (const uid of uids) await discardDraft(client, folder, uid)
  return { discarded: uids.length > 0 }
}

export async function runDraftOp(client, op, store) {
  if (op.kind === 'draft-discard') return discardSave(client, op.payload.saveId)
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
