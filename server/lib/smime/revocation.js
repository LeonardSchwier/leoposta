import { Integer } from 'asn1js'
import { CertificateRevocationList } from 'pkijs'
import { canSignLists, decodeCertificate, describe, encodeCertificate, loadCertificate, readBer, strongHash, trustedRoots, validAt } from './certificates.js'
import { engine } from './engine.js'
import { SmimeError } from './errors.js'

const NUMBER = '2.5.29.20'
const PARTIAL_OR_INDIRECT = new Set(['2.5.29.27', '2.5.29.28', '2.5.29.29', '2.5.29.46'])
const badList = () => new SmimeError('smime_bad_crl')

function complete({ extensions = [] } = {}) {
  const ids = new Set(extensions.map((e) => e.extnID))
  return ids.size === extensions.length && extensions.every((e) => !e.critical && !PARTIAL_OR_INDIRECT.has(e.extnID))
}

function parseList(bytes, now) {
  const schema = readBer(bytes)
  if (schema.valueBeforeDecodeView.length !== bytes.length) throw badList()
  const crl = new CertificateRevocationList({ schema })
  const updated = crl.thisUpdate.value.getTime()
  const expires = crl.nextUpdate?.value.getTime()
  if (!(updated <= now && now < expires) || !crl.signature.isEqual(crl.signatureAlgorithm) || !strongHash(crl.signatureAlgorithm)) throw badList()
  if (!complete(crl.crlExtensions) || crl.revokedCertificates?.some((entry) => !complete(entry.crlEntryExtensions))) throw badList()
  const number = crl.crlExtensions?.extensions.find((e) => e.extnID === NUMBER)?.parsedValue
  if (!(number instanceof Integer) || number.valueBlock.valueHexView.length > 20 || number.toBigInt() < 0n) throw badList()
  return { crl, updated, expires, number: number.toBigInt().toString() }
}

async function authentic(crl, issuer, now) {
  return crl.issuer.isEqual(issuer.pki.subject) && canSignLists(issuer) && validAt(issuer, now) &&
    await crl.verify({ issuerCertificate: issuer.pki }, engine)
}

export async function readRevocationList({ file, issuer, authorities, now }) {
  try {
    const pem = /^-----BEGIN X509 CRL-----([A-Za-z0-9+/=\s]+)-----END X509 CRL-----$/.exec(file.toString('latin1').trim())
    const bytes = pem ? Buffer.from(pem[1], 'base64') : file
    const { crl, ...dates } = parseList(bytes, now)
    const candidates = issuer ? [issuer] : trustedRoots(authorities).map((root) => root.raw)
    for (const raw of candidates) {
      const ca = loadCertificate(raw)
      if (!await authentic(crl, ca, now)) continue
      const { fingerprint, subject } = describe(ca)
      return { fingerprint, issuer: subject, certificate: encodeCertificate(ca), list: bytes.toString('base64'), ...dates }
    }
  } catch {
    throw badList()
  }
  throw badList()
}

export function revocationCheck(revocations = [], now) {
  const checked = new Map()
  async function currentList(issuer, fingerprint) {
    const stored = revocations.find((entry) => entry.fingerprint === fingerprint)
    if (!stored) return null
    try {
      const { crl } = parseList(Buffer.from(stored.list, 'base64'), now)
      return await authentic(crl, issuer, now) ? crl : null
    } catch {
      return null
    }
  }
  return async (path) => {
    let expires = Math.min(...path.map((c) => c.x509.validToDate.getTime()))
    for (let i = 1; i < path.length; i++) {
      const issuer = path[i]
      const { fingerprint } = describe(issuer)
      if (!checked.has(fingerprint)) checked.set(fingerprint, await currentList(issuer, fingerprint))
      const crl = checked.get(fingerprint)
      if (!crl) return { reason: 'revocation_unknown' }
      if (crl.isCertificateRevoked(path[i - 1].pki)) return { reason: 'revoked' }
      expires = Math.min(expires, crl.nextUpdate.value.getTime())
    }
    return { expires }
  }
}

export async function checkOwn({ certificate, chain, revocations, now }) {
  const check = revocationCheck(revocations, now)
  const issuers = revocations.map((entry) => decodeCertificate(entry.certificate))
  for (const cert of [certificate, ...chain].map(decodeCertificate)) {
    for (const issuer of issuers) {
      if (cert.x509.raw.equals(issuer.x509.raw) || !cert.x509.checkIssued(issuer.x509) || !cert.x509.verify(issuer.x509.publicKey)) continue
      const { reason } = await check([cert, issuer])
      if (reason) return reason
    }
  }
  return null
}
