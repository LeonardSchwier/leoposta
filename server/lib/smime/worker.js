import { parentPort } from 'node:worker_threads'
import { SmimeError } from './errors.js'
import { importPkcs12, openKey } from './pkcs12.js'
import { checkOwn, readRevocationList } from './revocation.js'
import { checkRecipients, encryptFor, openCms, readAuthority, signDetached, verifyDetached } from './cms.js'

const jobs = {
  importPkcs12,
  unlock: ({ keys, passphrase }) => keys.map((sealed) => {
    try { return openKey(sealed, passphrase) } catch { return null }
  }),
  verifyDetached,
  openCms,
  signDetached,
  encryptFor,
  checkRecipients,
  checkOwn,
  readRevocationList,
  readAuthority
}

const asBuffers = (data) => Object.fromEntries(Object.entries(data).map(([name, value]) =>
  [name, value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : value]))

parentPort.on('message', async ({ name, data }) => {
  try {
    parentPort.postMessage({ value: await jobs[name](asBuffers(data)) })
  } catch (err) {
    parentPort.postMessage({ code: err instanceof SmimeError ? err.code : 'smime_unreadable' })
  }
})
