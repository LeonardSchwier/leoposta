import crypto from 'node:crypto'
import {
  EncryptedData, PBES2Params, PBKDF2Params, PFX, PKCS8ShroudedKeyBag, PrivateKeyInfo, CertBag
} from 'pkijs'
import { engine } from './engine.js'
import { SmimeError } from './errors.js'
import { OID, arrayBuffer, describe, encodeCertificate, fromPki, readBer, supportedKey } from './certificates.js'

const ENCRYPTED_DATA = '1.2.840.113549.1.7.6'
const KEY_BAG = '1.2.840.113549.1.12.10.1.1'
const SHROUDED_BAG = '1.2.840.113549.1.12.10.1.2'
const PBKDF2 = '1.2.840.113549.1.5.12'
const MAX_FILE_BYTES = 256 * 1024
const MAX_ITERATIONS = 2_000_000
const MAX_KEYS = 8
const MAX_CERTIFICATES = 40
const MAX_CHAIN = 10
const STORED_ITERATIONS = 600_000

const copyOf = (block) => readBer(Buffer.from(block.toBER(false)))
const secretBytes = (text) => arrayBuffer(Buffer.from(text, 'utf-8'))

function assertModern(algorithm) {
  if (algorithm.algorithmId !== OID.pbes2) throw new SmimeError('smime_old_file')
  const { keyDerivationFunc } = new PBES2Params({ schema: copyOf(algorithm.algorithmParams) })
  if (keyDerivationFunc.algorithmId !== PBKDF2) throw new SmimeError('smime_old_file')
  const { iterationCount } = new PBKDF2Params({ schema: keyDerivationFunc.algorithmParams })
  if (!(iterationCount >= 1 && iterationCount <= MAX_ITERATIONS)) throw new SmimeError('smime_old_file')
}

function readFile(file) {
  if (file.length > MAX_FILE_BYTES) throw new SmimeError('smime_bad_file')
  try {
    const pfx = new PFX({ schema: readBer(file) })
    if (pfx.authSafe.contentType !== OID.data || !pfx.macData) throw new SmimeError('smime_bad_file')
    return pfx
  } catch {
    throw new SmimeError('smime_bad_file')
  }
}

function assertMac({ macData }) {
  if (!((macData.iterations || 1) <= MAX_ITERATIONS)) throw new SmimeError('smime_old_file')
  if (!engine.getAlgorithmByOID(macData.mac.digestAlgorithm.algorithmId)?.name) throw new SmimeError('smime_old_file')
}

async function openSafe(file, password) {
  const pfx = readFile(file)
  assertMac(pfx)
  const secret = secretBytes(password)
  try {
    await pfx.parseInternalValues({ password: secret, checkIntegrity: true })
  } catch {
    throw new SmimeError('smime_bad_password')
  }
  const safe = pfx.parsedValue.authenticatedSafe
  for (const content of safe.safeContents) {
    if (content.contentType === ENCRYPTED_DATA) assertModern(new EncryptedData({ schema: copyOf(content.content) }).encryptedContentInfo.contentEncryptionAlgorithm)
    else if (content.contentType !== OID.data) throw new SmimeError('smime_old_file')
  }
  try {
    await safe.parseInternalValues({ safeContents: safe.safeContents.map(() => ({ password: secret })) })
  } catch {
    throw new SmimeError('smime_bad_password')
  }
  return safe.parsedValue.safeContents.flatMap((c) => c.value.safeBags)
}

function keyFrom(bag, password) {
  const der = Buffer.from(bag.bagValue.toSchema().toBER(false))
  if (bag.bagId === KEY_BAG) return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  assertModern(bag.bagValue.encryptionAlgorithm)
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8', passphrase: password })
}

async function sealKey(key, passphrase) {
  const bag = new PKCS8ShroudedKeyBag({
    parsedValue: PrivateKeyInfo.fromBER(arrayBuffer(key.export({ format: 'der', type: 'pkcs8' })))
  })
  await bag.makeInternalValues({
    password: secretBytes(passphrase),
    contentEncryptionAlgorithm: { name: 'AES-CBC', length: 256 },
    hmacHashAlgorithm: 'SHA-256',
    iterationCount: STORED_ITERATIONS
  })
  return Buffer.from(bag.toSchema().toBER(false)).toString('base64')
}

export function openKey(sealed, passphrase) {
  try {
    return crypto.createPrivateKey({ key: Buffer.from(sealed, 'base64'), format: 'der', type: 'pkcs8', passphrase })
  } catch {
    throw new SmimeError('bad_passphrase')
  }
}

function chainAbove(leaf, others) {
  const chain = []
  let current = leaf
  while (chain.length < MAX_CHAIN) {
    const next = others.find((c) => c !== current && !chain.includes(c) && c.x509.ca && current.x509.checkIssued(c.x509))
    if (!next) break
    chain.push(next)
    current = next
  }
  return chain
}

export async function importPkcs12({ file, password, passphrase }) {
  const bags = await openSafe(file, password)
  const keyBags = bags.filter((b) => b.bagId === KEY_BAG || b.bagId === SHROUDED_BAG)
  const certBags = bags.filter((b) => b.bagValue instanceof CertBag && b.bagValue.parsedValue?.subject)
  if (!keyBags.length || !certBags.length) throw new SmimeError('smime_no_key')
  if (keyBags.length > MAX_KEYS || certBags.length > MAX_CERTIFICATES) throw new SmimeError('smime_bad_file')
  const certificates = certBags.map((b) => fromPki(b.bagValue.parsedValue))
  const found = []
  for (const bag of keyBags) {
    const key = keyFrom(bag, password)
    const own = certificates.find((c) => c.x509.checkPrivateKey(key))
    if (!own) continue
    if (!supportedKey(key)) throw new SmimeError('smime_key_type')
    found.push({
      ...describe(own),
      certificate: encodeCertificate(own),
      chain: chainAbove(own, certificates).map(encodeCertificate),
      key: await sealKey(key, passphrase)
    })
  }
  if (!found.length) throw new SmimeError('smime_no_key')
  return found
}
