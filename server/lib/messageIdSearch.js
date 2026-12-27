import { MailActionError } from './removal.js'

export async function uidsWithMessageId(client, path, messageId) {
  const lock = await client.getMailboxLock(path)
  try {
    const uids = await client.search({ header: { 'message-id': messageId } }, { uid: true })
    if (!uids) throw new MailActionError(`The server refused to search ${path}`)
    return uids
  } finally {
    lock.release()
  }
}

export function messageIdOf(source) {
  const text = Buffer.from(source).toString('latin1')
  const end = text.indexOf('\r\n\r\n')
  const head = `\r\n${end < 0 ? text : text.slice(0, end)}`
  const at = head.toLowerCase().indexOf('\r\nmessage-id:')
  if (at < 0) return ''
  const open = head.indexOf('<', at)
  const close = head.indexOf('>', open)
  return open < 0 || close < 0 ? '' : head.slice(open, close + 1)
}
