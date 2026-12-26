import crypto from 'node:crypto'
import * as openpgp from 'openpgp'
import { zbase32 } from './keyLookup.js'
import { PgpKeyError, ownKey, savePgp, checkNewPassphrase } from './pgp.js'

const PHRASE_BYTES = 20
export const MAX_RECOVERY_FILE = 900_000
const MAX_OPENED_BYTES = 1_000_000

const WRITTEN_AS = { aeadProtect: false, s2kType: openpgp.enums.s2k.iterated, preferredCompressionAlgorithm: openpgp.enums.compression.uncompressed }

function isAsWritten({ packets }) {
  const [session, data] = packets
  return packets.length === 2 &&
    session instanceof openpgp.SymEncryptedSessionKeyPacket && session.version === 4 && session.s2k?.type === 'iterated' &&
    data instanceof openpgp.SymEncryptedIntegrityProtectedDataPacket && data.version === 1
}

const grouped = (text) => (text.match(/.{1,4}/g) || []).join('-')
const canonical = (phrase) => grouped(String(phrase || '').slice(0, 200).toLowerCase().replace(/[\s-]/g, ''))

export async function createRecovery(acct, fingerprint, passphrase) {
  const key = await ownKey(acct, fingerprint)
  if (key.isDecrypted()) throw new PgpKeyError('This key has no passphrase and is not written to a file', 409)
  let open
  try {
    open = await openpgp.decryptKey({ privateKey: key, passphrase: String(passphrase || '') })
  } catch {
    throw new PgpKeyError('Wrong passphrase for this private key')
  }
  const phrase = grouped(zbase32(crypto.randomBytes(PHRASE_BYTES)))
  const file = await openpgp.encrypt({ message: await openpgp.createMessage({ text: open.armor() }), passwords: [phrase], format: 'armored', config: WRITTEN_AS })
  if (file.length > MAX_RECOVERY_FILE) throw new PgpKeyError('This key is too large for a recovery file. Save a backup instead.', 409)
  return { phrase, file }
}

async function openRecovery(file, phrase) {
  if (typeof file !== 'string' || file.length > MAX_RECOVERY_FILE) throw new PgpKeyError('This is not a recovery file')
  let message
  try {
    message = await openpgp.readMessage({ armoredMessage: file })
  } catch {
    throw new PgpKeyError('This is not a recovery file')
  }
  if (!isAsWritten(message)) throw new PgpKeyError('This is not a recovery file')
  try {
    const { data } = await openpgp.decrypt({ message, passwords: [canonical(phrase)], config: { maxDecompressedMessageSize: MAX_OPENED_BYTES } })
    return await openpgp.readPrivateKey({ armoredKey: data })
  } catch {
    throw new PgpKeyError('The recovery phrase does not open this file')
  }
}

export async function restoreRecovery(acct, { file, phrase, passphrase, replace }) {
  if (!acct) throw new PgpKeyError('No account configured')
  checkNewPassphrase(passphrase)
  const key = await openRecovery(file, phrase)
  if (!key.isDecrypted()) throw new PgpKeyError('This is not a recovery file')
  const fingerprint = key.getFingerprint().toUpperCase()
  const protectedKey = await openpgp.encryptKey({ privateKey: key, passphrase })
  const exists = await ownKey(acct, fingerprint).then(() => true, (err) => {
    if (err.status === 404) return false
    throw err
  })
  if (exists && replace !== true) return { restored: false, exists: fingerprint }
  return { restored: true, fingerprint, state: await savePgp(acct, { privateAsc: protectedKey.armor(), passphrase }) }
}
