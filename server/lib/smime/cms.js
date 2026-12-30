import crypto from 'node:crypto'
import * as asn1js from 'asn1js'
import {
  Attribute, Certificate, ContentInfo, EncapsulatedContentInfo, EnvelopedData, IssuerAndSerialNumber,
  SignedAndUnsignedAttributes, SignedData, SignedDataVerifyError, SignerInfo
} from 'pkijs'
import { engine } from './engine.js'
import { SmimeError } from './errors.js'
import { normalAddress } from './address.js'
import { revocationCheck } from './revocation.js'
import {
  OID, arrayBuffer, decodeCertificate, describe, encodeCertificate, fromPki, isRoot, keyIdentifier, loadCertificate,
  readBer, strongDigest, strongHash, trustedPath, trustedRoots, validAt
} from './certificates.js'

const MAX_MESSAGE_CERTIFICATES = 20
const NO_KEYING_MATERIAL = false
const MAX_RECIPIENTS = 1000
const NO_CERTIFICATE_CODES = new Set([2, 3])
const HASH = 'SHA-256'

function readCms(bytes, type) {
  const info = new ContentInfo({ schema: readBer(bytes) })
  if (type && info.contentType !== type) throw new SmimeError('smime_unreadable')
  return info
}

const values = (signer, type) => signer.signedAttrs.attributes.filter((a) => a.type === type)

function attributesHold(signer, contentType) {
  if (!signer.signedAttrs) return false
  const types = values(signer, OID.contentType)
  const digests = values(signer, OID.messageDigest)
  return types.length === 1 && digests.length === 1 && types[0].values.length === 1 && digests[0].values.length === 1 &&
    types[0].values[0].valueBlock.toString() === contentType
}

const unproven = (reason, signer) => ({ verified: null, reason, ...(signer ? { signer } : {}) })
const broken = (reason, signer) => ({ verified: false, reason, ...(signer ? { signer } : {}) })

async function signatureHolds(signed, data) {
  try {
    const out = await signed.verify({ signer: 0, data, checkChain: false, extendedMode: true }, engine)
    return out.signatureVerified === true ? { certificate: out.signerCertificate } : { status: broken('signature') }
  } catch (err) {
    if (err instanceof SignedDataVerifyError && NO_CERTIFICATE_CODES.has(err.code)) return { status: unproven('no_certificate') }
    return { status: broken('signature') }
  }
}

function structureProblem(signed, data) {
  if (signed.signerInfos.length !== 1) return unproven(signed.signerInfos.length ? 'several_signers' : 'no_signer')
  if ((signed.certificates || []).length > MAX_MESSAGE_CERTIFICATES) return unproven('too_many_certificates')
  if (signed.encapContentInfo.eContentType !== OID.data) return unproven('unsupported')
  if (data && signed.encapContentInfo.eContent) return broken('content')
  const signer = signed.signerInfos[0]
  if (!strongDigest(signer.digestAlgorithm)) return unproven('weak_algorithm')
  if (signer.signatureAlgorithm.algorithmId !== OID.rsaEncryption && !strongHash(signer.signatureAlgorithm)) return unproven('weak_algorithm')
  return attributesHold(signer, OID.data) ? null : broken('attributes')
}

async function signatureStatus(signed, data, { authorities, from, now, revocations }) {
  const problem = structureProblem(signed, data)
  if (problem) return problem
  const { certificate, status } = await signatureHolds(signed, data ? arrayBuffer(data) : undefined)
  if (status) return status
  const leaf = fromPki(certificate)
  const signer = describe(leaf)
  if (!signer.canSign) return unproven('usage', signer)
  if (!validAt(leaf, now)) return unproven('expired', signer)
  const extras = signed.certificates.filter((c) => c instanceof Certificate && c !== certificate).map(fromPki)
  const path = await trustedPath(leaf, extras, trustedRoots(authorities), now)
  if (!path) return unproven('untrusted', signer)
  const authority = describe(path.at(-1)).subject
  const address = normalAddress(from)
  if (!address || !signer.addresses.includes(address)) return { ...unproven('address', signer), authority }
  const { reason, expires } = await revocationCheck(revocations, now)(path)
  if (reason) return { ...unproven(reason, signer), authority }
  return {
    verified: true, signer, authority, address, revocationExpires: expires,
    certificate: encodeCertificate(leaf), chain: path.slice(1, -1).map(encodeCertificate)
  }
}

export async function verifyDetached({ signature, data, ...context }) {
  let signed
  try {
    signed = new SignedData({ schema: readCms(signature, OID.signedData).content })
  } catch {
    return broken('unreadable')
  }
  return signatureStatus(signed, data, context).catch(() => broken('unreadable'))
}

const sameSerial = (id, pki) => id.issuer.isEqual(pki.issuer) && id.serialNumber.isEqual(pki.serialNumber)

function sameKeyId(block, pki) {
  const wanted = keyIdentifier(pki)
  if (!wanted || !block) return false
  const inner = block.idBlock?.isConstructed ? block.valueBlock.value[0] : block
  return Buffer.from(inner?.valueBlock?.valueHexView ?? []).equals(wanted)
}

function identifies(rid, pki) {
  if (!rid) return false
  if (rid instanceof IssuerAndSerialNumber) return sameSerial(rid, pki)
  if (rid.value instanceof IssuerAndSerialNumber) return sameSerial(rid.value, pki)
  return sameKeyId(rid.value?.subjectKeyIdentifier ?? rid.value ?? rid, pki)
}

function keysOf(info) {
  if (info.variant === 1) return [{ rid: info.value.rid }]
  if (info.variant === 2) return info.value.recipientEncryptedKeys.encryptedKeys.map((entry) => ({ rid: entry.rid, entry }))
  return []
}

function findRecipient(enveloped, own) {
  let locked = null
  for (const [index, info] of enveloped.recipientInfos.entries()) {
    for (const { rid, entry } of keysOf(info)) {
      for (const mine of own) {
        if (!identifies(rid, mine.pki)) continue
        if (mine.key) return { index, entry, mine }
        locked ??= { index, entry, mine }
      }
    }
  }
  return locked
}

function useOnly(agreement, entry) {
  agreement.recipientEncryptedKeys.encryptedKeys = [entry]
  agreement.ukm ??= NO_KEYING_MATERIAL
}

async function decryptEnveloped(content, own) {
  if (!own.length) throw new SmimeError('smime_no_certificate')
  const enveloped = new EnvelopedData({ schema: content })
  if (enveloped.recipientInfos.length > MAX_RECIPIENTS) throw new SmimeError('smime_unsupported')
  const found = findRecipient(enveloped, own.map((o) => ({ ...o, pki: decodeCertificate(o.certificate).pki })))
  if (!found) throw new SmimeError('smime_wrong_certificate')
  if (!found.mine.key) throw new SmimeError('smime_locked')
  if (found.entry) useOnly(enveloped.recipientInfos[found.index].value, found.entry)
  if (!engine.getAlgorithmByOID(enveloped.encryptedContentInfo.contentEncryptionAlgorithm.algorithmId)?.name) throw new SmimeError('smime_unsupported')
  try {
    const content = Buffer.from(await enveloped.decrypt(found.index, {
      recipientCertificate: found.mine.pki,
      recipientPrivateKey: arrayBuffer(found.mine.key.export({ format: 'der', type: 'pkcs8' }))
    }, engine))
    return { content, openedWith: found.mine.certificate }
  } catch (err) {
    if (err?.code === 'ERR_INVALID_ARG_VALUE') throw new SmimeError('smime_unsupported')
    throw new SmimeError('smime_decrypt_failed')
  }
}

export async function openCms({ cms, own, ...context }) {
  const info = readCms(cms)
  if (info.contentType === OID.envelopedData) return { type: 'enveloped', ...await decryptEnveloped(info.content, own) }
  if (info.contentType !== OID.signedData) throw new SmimeError('smime_unsupported')
  const signed = new SignedData({ schema: info.content })
  const eContent = signed.encapContentInfo.eContent
  if (!eContent) throw new SmimeError('smime_unsupported')
  if (!(eContent instanceof asn1js.OctetString)) throw new SmimeError('smime_unreadable')
  const content = Buffer.from(eContent.getValue())
  return { type: 'signed', content, status: await signatureStatus(signed, null, context).catch(() => broken('unreadable')) }
}

const capabilities = () => new asn1js.Sequence({
  value: [OID.aes256cbc, OID.aes128cbc].map((value) => new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value })] }))
})

function importSigningKey(key) {
  const der = key.export({ format: 'der', type: 'pkcs8' })
  const curve = { prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' }[key.asymmetricKeyDetails.namedCurve]
  const algorithm = curve ? { name: 'ECDSA', namedCurve: curve } : { name: 'RSASSA-PKCS1-v1_5', hash: HASH }
  return crypto.webcrypto.subtle.importKey('pkcs8', der, algorithm, false, ['sign'])
}

export async function signDetached({ data, certificate, chain, key, now }) {
  const leaf = decodeCertificate(certificate)
  if (!leaf.x509.checkPrivateKey(key)) throw new SmimeError('smime_no_key')
  const digest = arrayBuffer(crypto.createHash('sha256').update(data).digest())
  const attribute = (type, value) => new Attribute({ type, values: [value] })
  const signed = new SignedData({
    encapContentInfo: new EncapsulatedContentInfo({ eContentType: OID.data }),
    certificates: [leaf, ...chain.map(decodeCertificate).filter((c) => !isRoot(c))].map((c) => c.pki),
    signerInfos: [new SignerInfo({
      version: 1,
      sid: new IssuerAndSerialNumber({ issuer: leaf.pki.issuer, serialNumber: leaf.pki.serialNumber }),
      signedAttrs: new SignedAndUnsignedAttributes({
        type: 0,
        attributes: [
          attribute(OID.contentType, new asn1js.ObjectIdentifier({ value: OID.data })),
          attribute(OID.signingTime, new asn1js.UTCTime({ valueDate: new Date(now) })),
          attribute(OID.messageDigest, new asn1js.OctetString({ valueHex: digest })),
          attribute(OID.capabilities, capabilities())
        ]
      })
    })]
  })
  await signed.sign(await importSigningKey(key), 0, HASH, undefined, engine)
  const der = Buffer.from(new ContentInfo({ contentType: OID.signedData, content: signed.toSchema(true) }).toSchema().toBER(false))
  const check = await signatureHolds(new SignedData({ schema: readCms(der, OID.signedData).content }), arrayBuffer(data))
  if (check.status) throw new SmimeError('smime_unreadable')
  return der
}

export async function encryptFor({ data, certificates }) {
  const enveloped = new EnvelopedData({ disableSplit: true })
  for (const text of certificates) {
    enveloped.addRecipientByCertificate(decodeCertificate(text).pki, { useOAEP: false, kdfAlgorithm: HASH, kekEncryptionLength: 256 }, undefined, engine)
  }
  await enveloped.encrypt({ name: 'AES-CBC', length: 256 }, arrayBuffer(data), engine)
  return Buffer.from(new ContentInfo({ contentType: OID.envelopedData, content: enveloped.toSchema() }).toSchema().toBER(false))
}

export async function checkRecipients({ entries, authorities, now, revocations }) {
  const roots = trustedRoots(authorities)
  const check = revocationCheck(revocations, now)
  const usable = []
  for (const { address, certificate, chain } of entries) {
    const leaf = decodeCertificate(certificate)
    const { canEncrypt, addresses } = describe(leaf)
    const path = canEncrypt && addresses.includes(address) && await trustedPath(leaf, chain.map(decodeCertificate), roots, now)
    usable.push(!!path && !(await check(path)).reason)
  }
  return usable
}

export function readAuthority({ file }) {
  const text = file.toString('latin1')
  const pem = /-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]{1,90000})-----END CERTIFICATE-----/.exec(text)
  let cert
  try {
    cert = loadCertificate(pem ? Buffer.from(pem[1], 'base64') : file)
  } catch {
    throw new SmimeError('smime_bad_authority')
  }
  if (!isRoot(cert)) throw new SmimeError('smime_bad_authority')
  const { fingerprint, subject, issuer, notBefore, notAfter } = describe(cert)
  return { fingerprint, subject, issuer, notBefore, notAfter, certificate: encodeCertificate(cert) }
}
