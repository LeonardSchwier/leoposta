import { MailActionError } from './removal.js'

const FLAG = /^\\?[A-Za-z0-9$_.-]{1,64}$/
export const MAX_FLAGS = 32

export function parseFlagList(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX_FLAGS) return null
  return value.every((flag) => typeof flag === 'string' && FLAG.test(flag)) ? value : null
}

export async function changeFlags(client, uid, { add = [], remove = [] }) {
  if (add.length > 0 && (await client.messageFlagsAdd(uid, add, { uid: true })) === false) {
    throw new MailActionError('The server refused to change the message flags')
  }
  if (remove.length > 0 && (await client.messageFlagsRemove(uid, remove, { uid: true })) === false) {
    throw new MailActionError('The server refused to change the message flags')
  }
}
