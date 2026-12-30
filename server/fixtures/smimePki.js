import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-smime-pki-'))
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
let count = 0

export const temp = (content, extension = 'bin') => {
  const file = path.join(dir, `f${++count}.${extension}`)
  if (content !== undefined) fs.writeFileSync(file, content)
  return file
}

export function openssl(args, input) {
  return execFileSync('openssl', args, { input, maxBuffer: 128 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] })
}

const KEY = {
  rsa: ['-newkey', 'rsa:2048'],
  ec: ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-pkeyopt', 'ec_param_enc:named_curve'],
  small: ['-newkey', 'rsa:1024']
}

const config = (subject, extensions) => temp(
  `[req]\ndistinguished_name=dn\nprompt=no\nutf8=yes\nstring_mask=utf8only\n[dn]\n${Object.entries(subject).map(([k, v]) => `${k}=${v}`).join('\n')}\n[ext]\n${extensions.join('\n')}\n`, 'cnf')

const CA_EXTENSIONS = ['basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash']

function entity(files, issuer) {
  const chain = issuer ? [issuer, ...issuer.chain] : []
  const own = { ...files, issuer, chain, pem: fs.readFileSync(files.cert), der: openssl(['x509', '-in', files.cert, '-outform', 'DER']) }
  own.issue = (options) => issue(own, options)
  own.intermediate = (name, extra = [], replace = CA_EXTENSIONS) => issue(own, { subject: { CN: name }, extensions: [...replace, ...extra], key: 'ec' })
  return own
}

export function root(name = 'Example Test Root', key = 'ec', extra = []) {
  const files = { key: temp(undefined, 'key'), cert: temp(undefined, 'crt') }
  openssl(['req', '-x509', ...KEY[key], '-nodes', '-keyout', files.key, '-out', files.cert, '-days', '3650', '-sha256', '-config', config({ CN: name }, [...CA_EXTENSIONS, ...extra]), '-extensions', 'ext'])
  return entity(files, null)
}

function issue(issuer, { email, name = 'Erika Muster', key = 'rsa', usage, extended = 'emailProtection', subject, extensions, digest = 'sha256', days = 365 }) {
  const files = { key: temp(undefined, 'key'), cert: temp(undefined, 'crt') }
  const csr = temp(undefined, 'csr')
  const cnf = config(subject || { CN: name }, extensions || [
    'basicConstraints=critical,CA:FALSE',
    `keyUsage=critical,${usage || (key === 'ec' ? 'digitalSignature,keyAgreement' : 'digitalSignature,keyEncipherment')}`,
    `extendedKeyUsage=${extended}`,
    `subjectAltName=${[].concat(email).map((e) => `email:${e}`).join(',')}`
  ])
  openssl(['req', '-new', ...KEY[key], '-nodes', '-keyout', files.key, '-out', csr, '-config', cnf])
  openssl(['x509', '-req', '-in', csr, '-CA', issuer.cert, '-CAkey', issuer.key, '-set_serial', String(1000 + ++count), '-days', String(days), `-${digest}`, '-extfile', cnf, '-extensions', 'ext', '-out', files.cert])
  return entity(files, issuer)
}

export function crl(issuer, revoked = []) {
  const configFile = temp([
    '[ca]', 'default_ca=issuer', '[issuer]', 'database=' + temp(''), 'certificate=' + issuer.cert,
    'private_key=' + issuer.key, 'default_md=sha256', 'default_crl_days=7',
    'crlnumber=' + temp(count.toString(16).padStart(8, '0') + '\n'), ''
  ].join('\n'), 'cnf')
  const args = ['ca', '-batch', '-config', configFile]
  for (const who of revoked) openssl([...args, '-revoke', who.cert])
  return openssl([...args, '-gencrl'])
}

export function pkcs12(who, password, extra = []) {
  const out = temp(undefined, 'p12')
  const chain = temp(who.chain.map((c) => c.pem).join('\n') || '', 'pem')
  openssl(['pkcs12', '-export', '-inkey', who.key, '-in', who.cert, ...(who.chain.length ? ['-certfile', chain] : []), '-out', out, '-passout', `pass:${password}`,
    ...(extra.length ? extra : ['-keypbe', 'AES-256-CBC', '-certpbe', 'AES-256-CBC', '-macalg', 'sha256'])])
  return fs.readFileSync(out)
}

const between = (who) => who.chain.slice(0, -1)

export function signCms(who, data, { attached = false, extra = [], certificates = between(who) } = {}) {
  const chain = temp(certificates.map((c) => c.pem).join('\n'), 'pem')
  return openssl(['cms', '-sign', '-binary', '-in', temp(data), '-signer', who.cert, '-inkey', who.key, '-outform', 'DER', '-md', 'sha256',
    ...(certificates.length ? ['-certfile', chain] : []), ...(attached ? ['-nodetach'] : []), ...extra])
}

export const encryptCms = (people, data, extra = ['-aes256']) =>
  openssl(['cms', '-encrypt', '-binary', '-in', temp(data), '-outform', 'DER', ...extra, ...people.map((p) => p.cert)])

export const decryptCms = (who, der) =>
  openssl(['cms', '-decrypt', '-binary', '-inform', 'DER', '-in', temp(der), '-recip', who.cert, '-inkey', who.key])

export const verifyMail = (raw, ca) =>
  openssl(['cms', '-verify', '-in', temp(raw, 'eml'), '-CAfile', ca.cert, '-purpose', 'smimesign'])

const wrap = (buffer) => buffer.toString('base64').replace(/(.{76})/g, '$1\r\n')
const HEAD = ({ from = 'Erika Muster <erika@example.test>', to = 'max@example.test', subject = 'S/MIME' }) =>
  `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\nMessage-ID: <smime-${++count}@example.test>\r\nMIME-Version: 1.0\r\n`

export const textPart = (text) => `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${text}`

export function detachedBody(part, signature) {
  return `Content-Type: multipart/signed; protocol="application/pkcs7-signature"; micalg=sha-256; boundary="sig"\r\n\r\n--sig\r\n${part}\r\n--sig\r\nContent-Type: application/pkcs7-signature; name="smime.p7s"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="smime.p7s"\r\n\r\n${wrap(signature)}\r\n--sig--\r\n`
}

export const opaqueBody = (der, type = 'enveloped-data') =>
  `Content-Type: application/pkcs7-mime; smime-type=${type}; name="smime.p7m"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="smime.p7m"\r\n\r\n${wrap(der)}\r\n`

export const mail = (body, head = {}) => Buffer.from(HEAD(head) + body)
export const signedMail = (who, text, head = {}, options = {}) => mail(detachedBody(textPart(text), signCms(who, Buffer.from(textPart(text)), options)), head)
export const base64 = (who) => who.der.toString('base64')
