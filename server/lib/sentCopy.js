import { getPoolFor, findSentPath } from './imap.js'
import { uidsWithMessageId } from './messageIdSearch.js'

const selectable = (m) => !m.flags?.has?.('\\Noselect') && !m.flags?.has?.('\\NonExistent')

export async function sentHolds(acct, messageId) {
  return getPoolFor(acct).run(async (client) => {
    const path = findSentPath((await client.list()).filter(selectable))
    if (path === null) return false
    return (await uidsWithMessageId(client, path, messageId)).length > 0
  }, 1)
}
