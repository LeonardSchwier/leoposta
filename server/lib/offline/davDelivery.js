import { strongCalendarTag } from '../dav.js'
import { CHANGED, publishedCalendarDraft } from './davQueue.js'

// The editor may still hold a local draft after its first PUT completed.
// Do not substitute the current server version for the one the user saw.
export async function completeCalendarDraft(identity, { withCopy, active, read }, save) {
  const etag = await withCopy(store => publishedCalendarDraft(store, identity))
  if (!etag) return null
  const refused = { conflict: CHANGED }
  if (!active()) return refused
  let response
  try {
    response = await read(identity.href, { 'If-Match': '"' + etag + '"' })
  } catch {
    return refused
  }
  if (response?.status !== 200 || strongCalendarTag(response.headers?.etag) !== etag || !active()) return refused
  return await withCopy(store => store.transaction(() => {
    if (!active() || publishedCalendarDraft(store, identity) !== etag) return refused
    return save(store, etag) ?? refused
  })) ?? refused
}
