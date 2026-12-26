import crypto from 'node:crypto'
import { CryptoEngine, setEngine } from 'pkijs'

const RSA_PKCS1 = 'RSAES-PKCS1-v1_5'
const TRIPLE_DES = 'DES-EDE3-CBC'
const TRIPLE_DES_OID = '1.2.840.113549.3.7'
const TRIPLE_DES_KEY_BYTES = 24

const nameOf = (algorithm) => (typeof algorithm === 'string' ? algorithm : algorithm?.name)
const bytesOf = (data) => (ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(data))
const exact = (buffer) => new Uint8Array(buffer).buffer

class NodeEngine extends CryptoEngine {
  getAlgorithmByOID(oid, safety, target) {
    if (oid === TRIPLE_DES_OID) return { name: TRIPLE_DES, length: 192 }
    return super.getAlgorithmByOID(oid, safety, target)
  }

  async importKey(format, data, algorithm, extractable, usages) {
    const name = nameOf(algorithm)
    if (name === TRIPLE_DES && format === 'raw') {
      const sent = bytesOf(data)
      return { algorithm: { name }, secret: sent.length === TRIPLE_DES_KEY_BYTES ? sent : crypto.randomBytes(TRIPLE_DES_KEY_BYTES) }
    }
    if (name !== RSA_PKCS1) return super.importKey(format, data, algorithm, extractable, usages)
    const key = bytesOf(data)
    return {
      algorithm: { name },
      key: format === 'spki'
        ? crypto.createPublicKey({ key, format: 'der', type: 'spki' })
        : crypto.createPrivateKey({ key, format: 'der', type: 'pkcs8' })
    }
  }

  async encrypt(algorithm, key, data) {
    if (nameOf(algorithm) !== RSA_PKCS1) return super.encrypt(algorithm, key, data)
    return exact(crypto.publicEncrypt({ key: key.key, padding: crypto.constants.RSA_PKCS1_PADDING }, bytesOf(data)))
  }

  async decrypt(algorithm, key, data) {
    const name = nameOf(algorithm)
    if (name === RSA_PKCS1) {
      return exact(crypto.privateDecrypt({ key: key.key, padding: crypto.constants.RSA_PKCS1_PADDING }, bytesOf(data)))
    }
    if (name === TRIPLE_DES) {
      const decipher = crypto.createDecipheriv('des-ede3-cbc', key.secret, bytesOf(algorithm.iv))
      return exact(Buffer.concat([decipher.update(bytesOf(data)), decipher.final()]))
    }
    return super.decrypt(algorithm, key, data)
  }
}

export const engine = new NodeEngine({ name: 'leoposta', crypto: crypto.webcrypto })
setEngine('leoposta', engine)
