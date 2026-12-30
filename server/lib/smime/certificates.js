import crypto from 'node:crypto'
import tls from 'node:tls'
import * as asn1js from 'asn1js'
import { Certificate, CertificateChainValidationEngine } from 'pkijs'
import { certificateAddress, isHostname } from './address.js'
import { engine } from './engine.js'
import { SmimeError } from './errors.js'

export const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  envelopedData: '1.2.840.113549.1.7.3',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  capabilities: '1.2.840.113549.1.9.15',
  aes256cbc: '2.16.840.1.101.3.4.1.42',
  aes128cbc: '2.16.840.1.101.3.4.1.2',
  pbes2: '1.2.840.113549.1.5.13',
  rsaEncryption: '1.2.840.113549.1.1.1'
}
const EXT = { keyUsage: '2.5.29.15', altName: '2.5.29.17', basic: '2.5.29.19', nameConstraints: '2.5.29.30', extendedUsage: '2.5.29.37', keyId: '2.5.29.14' }
const RELIED_ON = new Set(Object.values(EXT))
const PLAIN_TYPES = { [EXT.keyUsage]: asn1js.BitString, [EXT.keyId]: asn1js.OctetString }
const CRITICAL_KNOWN = new Set([EXT.keyUsage, EXT.altName, EXT.basic, EXT.nameConstraints, EXT.extendedUsage, '2.5.29.32', '2.5.29.33', '2.5.29.36', '2.5.29.54'])
const EMAIL_USAGES = ['1.3.6.1.5.5.7.3.4', '2.5.29.37.0']
const SUBJECT_EMAIL = '1.2.840.113549.1.9.1'
const NAME_PARTS = ['2.5.4.3', '2.5.4.10', '2.5.4.11', SUBJECT_EMAIL]
const RFC822 = 1
const USAGE = { sign: 0xC0, encipher: 0x20, agree: 0x08, certSign: 0x04, crlSign: 0x02 }
const CURVES = new Set(['prime256v1', 'secp384r1', 'secp521r1'])
const STRONG_HASHES = new Set(['SHA-256', 'SHA-384', 'SHA-512'])
const MAX_LABEL = 200
const MAX_CERT_BYTES = 64 * 1024
const MAX_PATH = 6
const MAX_ISSUER_CHECKS = 64
const LIMITS = { maxDepth: 40, maxNodes: 60_000, maxContentLength: 48 * 1024 * 1024, parseEmbedded: false }

export const arrayBuffer = (bytes) => new Uint8Array(bytes).buffer

export function readBer(bytes) {
  const asn1 = asn1js.fromBER(arrayBuffer(bytes), LIMITS)
  if (asn1.offset === -1) throw new SmimeError('smime_unreadable')
  return asn1.result
}

export const strongHash = (algorithm) => STRONG_HASHES.has(engine.getHashAlgorithm(algorithm))
export const strongDigest = (algorithm) => STRONG_HASHES.has(engine.getAlgorithmByOID(algorithm.algorithmId)?.name)

const extension = (pki, id) => (pki.extensions || []).find((e) => e.extnID === id)

export function supportedKey(key) {
  if (key.asymmetricKeyType === 'rsa') {
    const bits = key.asymmetricKeyDetails.modulusLength
    return bits >= 2048 && bits <= 8192
  }
  return key.asymmetricKeyType === 'ec' && CURVES.has(key.asymmetricKeyDetails.namedCurve)
}

export function loadCertificate(der) {
  if (der.length > MAX_CERT_BYTES) throw new SmimeError('smime_unreadable')
  const x509 = new crypto.X509Certificate(der)
  return { x509, pki: new Certificate({ schema: readBer(x509.raw) }) }
}

export const fromPki = (pki) => loadCertificate(Buffer.from(pki.toSchema().toBER(false)))
export const encodeCertificate = (cert) => cert.x509.raw.toString('base64')
export const decodeCertificate = (text) => loadCertificate(Buffer.from(text, 'base64'))

const plain = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').trim().slice(0, MAX_LABEL)

function nameLabel(name) {
  for (const type of NAME_PARTS) {
    const part = name.typesAndValues.find((t) => t.type === type)
    const text = part && plain(part.value.valueBlock.value)
    if (text) return text
  }
  return '(no name)'
}

const subjectNames = (pki) => pki.subject.typesAndValues.filter((t) => t.type === SUBJECT_EMAIL).map((t) => t.value.valueBlock.value)
const alternativeNames = (pki) => (extension(pki, EXT.altName)?.parsedValue?.altNames || []).filter((n) => n.type === RFC822).map((n) => n.value)

function addressesOf(pki) {
  const alternative = alternativeNames(pki)
  return [...new Set((alternative.length ? alternative : subjectNames(pki)).map(certificateAddress).filter(Boolean))]
}

function usageBits(pki) {
  const found = extension(pki, EXT.keyUsage)
  if (!found) return 0xFF
  return new Uint8Array(found.parsedValue?.valueBlock?.valueHexView ?? [0])[0] ?? 0
}

function allowsEmail(pki) {
  const found = extension(pki, EXT.extendedUsage)
  return !found || (found.parsedValue?.keyPurposes || []).some((p) => EMAIL_USAGES.includes(p))
}

const uniqueExtensions = (pki) => new Set((pki.extensions || []).map((e) => e.extnID)).size === (pki.extensions || []).length
const isRead = ({ extnID, parsedValue }) => !!parsedValue && !parsedValue.parsingError && (!PLAIN_TYPES[extnID] || parsedValue instanceof PLAIN_TYPES[extnID])
export const readableExtensions = (pki) => uniqueExtensions(pki) && (pki.extensions || []).every((e) => {
  if (e.critical && !CRITICAL_KNOWN.has(e.extnID)) return false
  return (!e.critical && !RELIED_ON.has(e.extnID)) || isRead(e)
})

export function describe({ x509, pki }) {
  const bits = usageBits(pki)
  const usable = !x509.ca && supportedKey(x509.publicKey) && allowsEmail(pki) && readableExtensions(pki)
  const encryption = x509.publicKey.asymmetricKeyType === 'rsa' ? USAGE.encipher : USAGE.agree
  return {
    fingerprint: x509.fingerprint256.replaceAll(':', ''),
    subject: nameLabel(pki.subject),
    issuer: nameLabel(pki.issuer),
    addresses: addressesOf(pki),
    notBefore: x509.validFromDate.toISOString(),
    notAfter: x509.validToDate.toISOString(),
    canSign: usable && (bits & USAGE.sign) !== 0,
    canEncrypt: usable && (bits & encryption) !== 0
  }
}

export function keyIdentifier(pki) {
  const value = extension(pki, EXT.keyId)?.parsedValue?.valueBlock?.valueHexView
  return value ? Buffer.from(value) : null
}

export const validAt = ({ x509 }, now) => x509.validFromDate.getTime() <= now && now <= x509.validToDate.getTime()
export const canSignLists = ({ x509, pki }) => x509.ca && readableExtensions(pki) && supportedKeyOrLarger(x509.publicKey) && (usageBits(pki) & USAGE.crlSign) !== 0

const selfSigned = ({ x509 }) => x509.subject === x509.issuer && x509.verify(x509.publicKey)

export function isRoot(cert) {
  return cert.x509.ca && selfSigned(cert) && readableExtensions(cert.pki) && supportedKeyOrLarger(cert.x509.publicKey) && (usageBits(cert.pki) & USAGE.certSign) !== 0
}

const supportedKeyOrLarger = (key) => supportedKey(key) || (key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength > 8192)

let builtIn = null
function builtInRoots() {
  builtIn ??= tls.rootCertificates.map((pem) => new crypto.X509Certificate(pem))
  return builtIn
}

export function trustedRoots(own) {
  return [...own.map((text) => decodeCertificate(text).x509), ...builtInRoots()]
}

const issued = (issuer, cert) => issuer.ca && cert.checkIssued(issuer) && cert.verify(issuer.publicKey)

function pathLengthsHold(path) {
  return path.every((cert, i) => {
    if (i === 0) return true
    const limit = extension(cert.pki, EXT.basic)?.parsedValue?.pathLenConstraint
    if (limit === undefined || limit === null) return true
    const below = path.slice(1, i).filter((c) => c.x509.subject !== c.x509.issuer).length
    return typeof limit === 'number' && below <= limit
  })
}

function namesAreClear(path) {
  const constraints = path.slice(1).map((c) => extension(c.pki, EXT.nameConstraints)).filter(Boolean)
  if (!constraints.length) return true
  const leaf = path[0].pki
  const alternative = alternativeNames(leaf)
  const address = alternative.length === 1 ? certificateAddress(alternative[0]) : null
  if (!address || !subjectNames(leaf).every((name) => certificateAddress(name) === address)) return false
  return constraints.every((c) => !!c.parsedValue && addressAllowed(address, c.parsedValue))
}

function addressWithin(address, base) {
  const wanted = String(base).toLowerCase()
  if (wanted.includes('@')) return certificateAddress(wanted) ? address === wanted : null
  if (!isHostname(wanted.replace(/^\./, ''))) return null
  const domain = address.slice(address.indexOf('@') + 1)
  return wanted.startsWith('.') ? domain.endsWith(wanted) : domain === wanted
}

function addressAllowed(address, { permittedSubtrees = [], excludedSubtrees = [] }) {
  const matches = (trees) => trees.filter((t) => t.base.type === RFC822).map((t) => addressWithin(address, t.base.value))
  const permitted = matches(permittedSubtrees)
  const excluded = matches(excludedSubtrees)
  if ([...permitted, ...excluded].includes(null)) return false
  return (!permitted.length || permitted.includes(true)) && !excluded.includes(true)
}

async function pathHolds(path, now) {
  const upper = path.slice(1)
  if (!path.every((c) => validAt(c, now) && readableExtensions(c.pki))) return false
  if (!path.slice(0, -1).every((c) => strongHash(c.pki.signatureAlgorithm) && supportedKeyOrLarger(c.x509.publicKey))) return false
  if (!upper.every((c) => (usageBits(c.pki) & USAGE.certSign) !== 0)) return false
  if (!upper.slice(0, -1).every((c) => allowsEmail(c.pki))) return false
  if (!pathLengthsHold(path) || !namesAreClear(path)) return false
  const rootLimits = extension(upper.at(-1).pki, EXT.nameConstraints)?.parsedValue
  const checked = await new CertificateChainValidationEngine({
    trustedCerts: [upper.at(-1).pki],
    certs: [...upper.slice(0, -1).map((c) => c.pki), path[0].pki],
    checkDate: new Date(now)
  }).verify({
    initialPermittedSubtreesSet: rootLimits?.permittedSubtrees || [],
    initialExcludedSubtreesSet: rootLimits?.excludedSubtrees || []
  }, engine)
  return checked.result === true
}

export async function trustedPath(leaf, extras, roots, now) {
  let checks = MAX_ISSUER_CHECKS
  const confirms = (issuer, cert) => checks-- > 0 && issued(issuer, cert)
  async function extend(path) {
    const cert = path.at(-1).x509
    for (const root of roots) {
      if (root.subject !== cert.issuer || !confirms(root, cert)) continue
      const whole = [...path, loadCertificate(root.raw)]
      if (await pathHolds(whole, now)) return whole
    }
    if (path.length >= MAX_PATH) return null
    for (const extra of extras) {
      if (extra.x509.subject !== cert.issuer || path.some((c) => c.x509.raw.equals(extra.x509.raw)) || !confirms(extra.x509, cert)) continue
      const found = await extend([...path, extra])
      if (found) return found
    }
    return null
  }
  return extend([leaf])
}
