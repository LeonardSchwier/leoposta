import { DATA_DIR, state } from '../state.js'
import { createImapClient } from '../imap.js'
import { createManager } from './manager.js'
import { checkStoreInWorker } from './check.js'

export const offline = createManager({
  dataDir: DATA_DIR,
  accounts: () => state.accounts,
  makeClient: (acct) => createImapClient(acct, { qresync: true }),
  check: checkStoreInWorker,
})
