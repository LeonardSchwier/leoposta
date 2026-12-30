import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import tls from 'node:tls'
import { base64, crl, decryptCms, encryptCms, openssl, pkcs12, root, signCms, temp } from '../../fixtures/smimePki.js'
import { checkRecipients, encryptFor, openCms, readAuthority, signDetached, verifyDetached } from './cms.js'
import { loadCertificate, readableExtensions } from './certificates.js'
import { importPkcs12, openKey } from './pkcs12.js'

const DATA = Buffer.from('Content-Type: text/plain\r\n\r\nGenuine text\r\n')
const FROM = 'erika@example.test'
const PASS = 'long enough ✓'
const DAY = 86_400_000
let ca, middle, erika, erikaEc, other

const keyOf = (who) => crypto.createPrivateKey(fs.readFileSync(who.key))
const own = (who, key = keyOf(who)) => ({ certificate: base64(who), key })
function list(issuer, revoked = []) {
  const fingerprint = crypto.createHash('sha256').update(issuer.der).digest('hex').toUpperCase()
  const der = openssl(['crl', '-outform', 'DER'], crl(issuer, revoked))
  return { fingerprint, certificate: base64(issuer), list: der.toString('base64') }
}
const lists = new Map()
const listsFor = (...issuers) => [...new Set(issuers)].map((issuer) => {
  if (!lists.has(issuer)) lists.set(issuer, list(issuer))
  return lists.get(issuer)
})
const context = (more = {}) => ({ authorities: [base64(ca)], revocations: listsFor(ca, middle), from: FROM, now: Date.now(), ...more })
const verify = (signature, more = {}) => verifyDetached({ signature, data: DATA, ...context(more) })
const code = (wanted) => (err) => err.code === wanted

before(() => {
  ca = root()
  middle = ca.intermediate('Example Test Issuing CA')
  erika = middle.issue({ email: FROM })
  erikaEc = middle.issue({ email: FROM, key: 'ec' })
  other = root('Somebody Else Root')
})

test('revoked senders and intermediates cannot verify mail or receive encrypted replies', async () => {
  const signature = signCms(erika, DATA)
  const entries = [{ address: FROM, certificate: base64(erika), chain: [base64(middle)] }]
  for (const revocations of [[list(ca), list(middle, [erika])], [list(ca, [middle]), list(middle)]]) {
    const result = await verify(signature, { revocations })
    assert.deepEqual([result.verified, result.reason], [null, 'revoked'])
    assert.deepEqual(await checkRecipients({ entries, ...context({ revocations }) }), [false])
  }
})

test('every issuer must supply a current, authentic complete revocation list', async () => {
  const signature = signCms(erika, DATA)
  const entries = [{ address: FROM, certificate: base64(erika), chain: [base64(middle)] }]
  const [rootList, leafList] = listsFor(ca, middle)
  const wrongIssuer = { ...leafList, list: list(other).list }
  for (const more of [{ revocations: [] }, { revocations: [leafList] }, { revocations: [rootList] },
    { revocations: [rootList, wrongIssuer] }, { now: Date.now() + 8 * DAY }]) {
    const result = await verify(signature, more)
    assert.deepEqual([result.verified, result.reason], [null, 'revocation_unknown'])
    assert.deepEqual(await checkRecipients({ entries, ...context(more) }), [false])
  }
  const issuer = ca.intermediate('No list signing', [], ['basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign'])
  const out = await verify(signCms(issuer.issue({ email: FROM }), DATA), { revocations: listsFor(ca, issuer) })
  assert.equal(out.reason, 'revocation_unknown')
})

test('a signature is verified only with signature, chain and address', async () => {
  for (const who of [erika, erikaEc]) {
    const out = await verify(signCms(who, DATA))
    assert.equal(out.verified, true, JSON.stringify(out))
    assert.deepEqual(out.signer.addresses, [FROM])
    assert.equal(out.authority, 'Example Test Root')
    assert.equal(out.chain.length, 1)
  }
})

test('the From address is compared without case', async () => {
  assert.equal((await verify(signCms(erika, DATA), { from: 'Erika@Example.TEST' })).verified, true)
})

test('changed content is an invalid signature', async () => {
  const signature = signCms(erika, DATA)
  const out = await verifyDetached({ signature, data: Buffer.from(DATA.toString().replace('Genuine', 'Changed')), ...context() })
  assert.equal(out.verified, false)
  assert.equal(out.signer, undefined)
})

test('an unknown authority, a missing intermediate and another sender are not verified', async () => {
  const signature = signCms(erika, DATA)
  assert.deepEqual([(await verify(signature, { authorities: [] })).verified, (await verify(signature, { authorities: [] })).reason], [null, 'untrusted'])
  assert.equal((await verify(signature, { authorities: [base64(other)] })).reason, 'untrusted')
  assert.equal((await verify(signCms(erika, DATA, { certificates: [] }))).reason, 'untrusted')
  for (const from of ['mallory@example.test', null, '']) {
    const out = await verify(signature, { from })
    assert.deepEqual([out.verified, out.reason], [null, 'address'])
  }
})

test('a forged issuer with the right name but another key is not trusted', async () => {
  const fake = root('Example Test Root').issue({ email: FROM })
  assert.equal((await verify(signCms(fake, DATA, { certificates: [fake.issuer] }))).reason, 'untrusted')
})

test('an expired or not yet valid certificate is not verified', async () => {
  const signature = signCms(erika, DATA)
  assert.equal((await verify(signature, { now: Date.now() + 400 * DAY })).reason, 'expired')
  assert.equal((await verify(signature, { now: Date.now() - 2 * DAY })).reason, 'expired')
})

test('an ordinary certificate cannot issue others, and the path length limit holds', async () => {
  const below = erika.issue({ email: 'boss@example.test' })
  assert.equal((await verify(signCms(below, DATA, { certificates: [erika, middle] }), { from: 'boss@example.test' })).reason, 'untrusted')
  const limited = ca.intermediate('Limited CA', [], ['basicConstraints=critical,CA:TRUE,pathlen:0', 'keyUsage=critical,keyCertSign,cRLSign'])
  assert.equal((await verify(signCms(limited.issue({ email: FROM }), DATA), { revocations: listsFor(ca, limited) })).verified, true)
  const tooDeep = limited.intermediate('Too Deep CA').issue({ email: FROM })
  assert.equal((await verify(signCms(tooDeep, DATA))).reason, 'untrusted')
})

test('name constraints, wrong usages and weak algorithms are not verified', async () => {
  const constrained = ca.intermediate('Constrained CA', ['nameConstraints=critical,permitted;email:company.test'])
  assert.equal((await verify(signCms(constrained.issue({ email: 'erika@company.test' }), DATA), { from: 'erika@company.test', revocations: listsFor(ca, constrained) })).verified, true)
  assert.equal((await verify(signCms(constrained.issue({ email: FROM }), DATA))).reason, 'untrusted')
  assert.equal((await verify(signCms(constrained.issue({ email: ['erika@company.test', FROM] }), DATA))).reason, 'untrusted')
  assert.equal((await verify(signCms(ca.issue({ email: FROM, extended: 'serverAuth' }), DATA))).reason, 'usage')
  assert.equal((await verify(signCms(ca.issue({ email: FROM, usage: 'keyEncipherment' }), DATA))).reason, 'usage')
  assert.equal((await verify(signCms(ca.issue({ email: FROM, digest: 'sha1' }), DATA))).reason, 'untrusted')
  assert.equal((await verify(signCms(erika, DATA, { extra: ['-md', 'sha1'] }))).reason, 'weak_algorithm')
})

const VICTIM = 'ceo@victim.test'
const trusts = async (authority, who) => (await verify(signCms(who, DATA), { from: VICTIM, authorities: [base64(authority)], revocations: listsFor(...who.chain) })).verified === true

test('a constrained authority cannot confirm an address outside its domain, however the name is written', async () => {
  const limits = ['nameConstraints=critical,permitted;email:evil.test,permitted;email:.evil.test']
  const middleLimited = ca.intermediate('Evil CA', limits)
  const rootLimited = root('Evil Root', 'ec', limits)
  const forms = [
    ['@evil.test', VICTIM], ['ceo@victim.test/.evil.test'], ['ceo@victim.test?.evil.test'], ['ceo@victim%2etest/.evil.test'], ['ceo@evil.test@victim.test'],
    [VICTIM], [VICTIM, 'x@evil.test'], ['x@evil.test', VICTIM], [VICTIM, VICTIM]
  ]
  for (const [authority, issuer] of [[ca, middleLimited], [rootLimited, rootLimited]]) {
    for (const email of forms) assert.equal(await trusts(authority, issuer.issue({ email })), false, `${authority === ca ? 'middle' : 'root'}: ${email}`)
    const honest = await verify(signCms(issuer.issue({ email: 'x@evil.test' }), DATA), { from: 'x@evil.test', authorities: [base64(authority)], revocations: listsFor(authority, issuer) })
    assert.equal(honest.verified, true)
  }
})

test('without constraints a malformed name is no address either', async () => {
  for (const email of [['ceo@victim.test/.evil.test'], ['ceo@victim%2etest'], ['ceo@evil.test@victim.test'], ['ceo@@victim.test']]) {
    assert.equal(await trusts(ca, ca.issue({ email })), false, String(email))
  }
})

test('constraints of the trusted root hold: excluded domains and directory names too', async () => {
  const excluding = root('Excluding Root', 'ec', ['nameConstraints=critical,excluded;email:victim.test'])
  assert.equal(await trusts(excluding, excluding.issue({ email: VICTIM })), false)
  const through = excluding.intermediate('Below Excluding')
  assert.equal(await trusts(excluding, through.issue({ email: VICTIM })), false)
  const named = root('Named Root', 'ec', ['nameConstraints=critical,permitted;dirName:allowed', '[allowed]', 'O=Allowed Company'])
  assert.equal(await trusts(named, named.issue({ email: VICTIM })), false)
  const open = root('Open Root')
  assert.equal(await trusts(open, open.issue({ email: VICTIM })), true)
})

const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag, body.length]), body]) }
const derText = (der) => `DER:${der.toString('hex').match(/../g).join(':')}`
const limitsWithMinimum = derText(tlv(0x30, tlv(0xa0, ...['evil.test', '.evil.test'].map((base) => tlv(0x30, tlv(0x81, Buffer.from(base)), tlv(0x80, Buffer.from([0])))))))

test('constraints that cannot be read are not taken for no constraints', async () => {
  for (const critical of ['critical,', '']) {
    const limits = [`nameConstraints=${critical}${limitsWithMinimum}`]
    const below = ca.intermediate('Unread CA', limits)
    const top = root('Unread Root', 'ec', limits)
    const between = top.intermediate('Below Unread Root')
    for (const [name, authority, issuer] of [['intermediate', ca, below], ['root', top, top], ['root above', top, between]]) {
      const out = await verify(signCms(issuer.issue({ email: VICTIM }), DATA), { from: VICTIM, authorities: [base64(authority)] })
      assert.deepEqual([out.verified, out.reason], [null, 'untrusted'], `${name} ${critical}`)
      const entries = [{ address: VICTIM, certificate: base64(issuer.issue({ email: VICTIM })), chain: issuer.chain.length ? [base64(issuer)] : [] }]
      assert.deepEqual(await checkRecipients({ entries, authorities: [base64(authority)], now: Date.now() }), [false])
    }
    assert.throws(() => readAuthority({ file: top.der }), code('smime_bad_authority'))
  }
})

test('other relied-on extensions that cannot be read are refused too', async () => {
  const garbage = derText(tlv(0x30, tlv(0x02, Buffer.from([1])), tlv(0x02, Buffer.from([1]))))
  const base = { 'keyUsage=critical': 'digitalSignature', extendedKeyUsage: 'emailProtection', subjectAltName: `email:${VICTIM}` }
  const issueWith = (more) => ca.issue({ extensions: ['basicConstraints=critical,CA:FALSE', ...Object.entries({ ...base, ...more }).map(([k, v]) => `${k}${k.includes('=') ? ',' : '='}${v}`)], subject: { CN: 'Ceo', emailAddress: VICTIM } })
  assert.equal(await trusts(ca, issueWith({})), true)
  for (const id of ['subjectAltName', 'extendedKeyUsage', 'keyUsage=critical']) assert.equal(await trusts(ca, issueWith({ [id]: garbage })), false, id)
  assert.equal(await trusts(ca, issueWith({ 'certificatePolicies=critical': garbage })), false)
  assert.equal(await trusts(ca, issueWith({ certificatePolicies: garbage })), true, 'an unused one that is not critical does not matter')
})

test('every built-in authority still has readable extensions', () => {
  const refused = tls.rootCertificates.map((pem) => loadCertificate(new crypto.X509Certificate(pem).raw)).filter((c) => !readableExtensions(c.pki))
  assert.deepEqual(refused.map((c) => c.x509.subject), [])
})

test('attached content must be an octet string', async () => {
  const cms = signCms(erika, DATA, { attached: true })
  const at = cms.indexOf(Buffer.concat([Buffer.from([0x04, DATA.length]), DATA]))
  assert.ok(at > 0)
  for (const tag of [0x03, 0x0c, 0x13, 0x16, 0x1a, 0x1e, 0x44, 0x80]) {
    const changed = Buffer.from(cms)
    changed[at] = tag
    await assert.rejects(openCms({ cms: changed, own: [], ...context() }), (err) => /^smime_/.test(err.code), `tag ${tag}`)
  }
})

test('a signature that brings its own content does not vouch for the shown content', async () => {
  const signature = signCms(erika, Buffer.from('something else'), { attached: true })
  const out = await verify(signature)
  assert.deepEqual([out.verified, out.reason], [false, 'content'])
})

test('a signature without signed attributes is refused', async () => {
  const out = await verify(signCms(erika, DATA, { extra: ['-noattr'] }))
  assert.deepEqual([out.verified, out.reason], [false, 'attributes'])
})

test('two signers and no signer are not verified', async () => {
  const second = signCms(erika, DATA, { extra: ['-signer', erikaEc.cert, '-inkey', erikaEc.key] })
  assert.equal((await verify(second)).reason, 'several_signers')
  const none = openssl(['crl2pkcs7', '-nocrl', '-certfile', erika.cert, '-outform', 'DER'])
  assert.equal((await verify(none)).verified, null)
})

test('an opaque signature gives its content', async () => {
  const out = await openCms({ cms: signCms(erika, DATA, { attached: true }), own: [], ...context() })
  assert.equal(out.type, 'signed')
  assert.deepEqual(out.content, DATA)
  assert.equal(out.status.verified, true)
  const streamed = signCms(erika, DATA, { attached: true, extra: ['-stream'] })
  assert.deepEqual((await openCms({ cms: streamed, own: [], ...context() })).content, DATA)
})

test('mail encrypted by OpenSSL is opened (RSA, RSA-OAEP, EC, AES-128, 3DES, several recipients)', async () => {
  const cases = [
    [[erika], ['-aes256']], [[erika], ['-aes128']], [[erika], ['-des3']], [[erikaEc], ['-aes256']], [[erikaEc, erika], ['-aes256']],
    [[], ['-aes256', '-recip', erika.cert, '-keyopt', 'rsa_padding_mode:oaep', '-keyopt', 'rsa_oaep_md:sha256']],
    [[erika], ['-aes256', '-stream']], [[erika], ['-aes256', '-keyid']]
  ]
  for (const [people, options] of cases) {
    const cms = encryptCms(people, DATA, options)
    const out = await openCms({ cms, own: [own(people[0] ?? erika)], ...context() })
    assert.equal(out.type, 'enveloped')
    assert.deepEqual(out.content, DATA, options.join(' '))
  }
})

test('with a renewal, either unlocked certificate opens a message sent to both', async () => {
  const renewed = middle.issue({ email: FROM })
  const cms = encryptCms([erika, renewed], DATA)
  for (const [locked, ready] of [[erika, renewed], [renewed, erika]]) {
    const result = await openCms({ cms, own: [own(locked, null), own(ready)], ...context() })
    assert.deepEqual(result.content, DATA)
  }
  await assert.rejects(openCms({ cms, own: [own(erika, null), own(renewed, null)], ...context() }), code('smime_locked'))
})

test('mail encrypted here is opened by OpenSSL, by every recipient', async () => {
  const cms = await encryptFor({ data: DATA, certificates: [erika, erikaEc].map(base64) })
  assert.equal(cms.includes(Buffer.from('Genuine')), false)
  for (const who of [erika, erikaEc]) assert.deepEqual(decryptCms(who, cms), DATA)
})

test('a wrong, a missing and a locked certificate are told apart, damage gives one error', async () => {
  const cms = encryptCms([erika], DATA)
  await assert.rejects(openCms({ cms, own: [], ...context() }), code('smime_no_certificate'))
  await assert.rejects(openCms({ cms, own: [own(erikaEc)], ...context() }), code('smime_wrong_certificate'))
  await assert.rejects(openCms({ cms, own: [own(erika, null)], ...context() }), code('smime_locked'))
  await assert.rejects(openCms({ cms, own: [own(erika, keyOf(middle.issue({ email: FROM })))], ...context() }), code('smime_decrypt_failed'))
})

test('a signature made here is accepted by OpenSSL and by Leoposta', async () => {
  for (const who of [erika, erikaEc]) {
    const signature = await signDetached({ data: DATA, certificate: base64(who), chain: [base64(middle), base64(ca)], key: keyOf(who), now: Date.now() })
    const out = openssl(['cms', '-verify', '-binary', '-inform', 'DER', '-in', temp(signature), '-content', temp(DATA), '-CAfile', ca.cert, '-purpose', 'smimesign'])
    assert.deepEqual(out, DATA)
    assert.equal((await verify(signature)).verified, true)
  }
})

test('a certificate file is imported with its chain, and the key is sealed again', async () => {
  for (const password of ['simple', 'Schlüssel €', '']) {
    const [found, ...rest] = await importPkcs12({ file: pkcs12(erika, password), password, passphrase: PASS })
    assert.equal(rest.length, 0)
    assert.deepEqual([found.addresses, found.canSign, found.canEncrypt, found.subject, found.issuer, found.chain.length], [[FROM], true, true, 'Erika Muster', 'Example Test Issuing CA', 2])
    assert.ok(openKey(found.key, PASS).equals(keyOf(erika)))
    assert.throws(() => openKey(found.key, 'wrong passphrase'), code('bad_passphrase'))
    const sealed = openssl(['asn1parse', '-inform', 'DER', '-in', temp(Buffer.from(found.key, 'base64'))]).toString()
    assert.match(sealed, /PBKDF2[\s\S]*INTEGER\s+:0927C0[\s\S]*hmacWithSHA256[\s\S]*aes-256-cbc/)
  }
  const ec = await importPkcs12({ file: pkcs12(erikaEc, 'pw'), password: 'pw', passphrase: PASS })
  assert.equal(ec[0].canEncrypt, true)
})

test('bad certificate files give a clear reason', async () => {
  const load = (file, password = 'pw') => importPkcs12({ file, password, passphrase: PASS })
  await assert.rejects(load(pkcs12(erika, 'pw'), 'other'), code('smime_bad_password'))
  await assert.rejects(load(Buffer.from('not a file')), code('smime_bad_file'))
  await assert.rejects(load(Buffer.alloc(300 * 1024, 0x30)), code('smime_bad_file'))
  await assert.rejects(load(pkcs12(erika, 'pw', ['-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES', '-macalg', 'sha1'])), code('smime_old_file'))
  await assert.rejects(load(pkcs12(erika, 'pw', ['-nokeys'])), code('smime_no_key'))
  await assert.rejects(load(pkcs12(erika, 'pw', ['-nomac'])), code('smime_bad_file'))
  await assert.rejects(load(pkcs12(ca.issue({ email: FROM, key: 'small' }), 'pw')), code('smime_key_type'))
})

test('a recipient certificate is used only for its address and while its chain holds', async () => {
  const address = FROM
  const entries = [{ address, certificate: base64(erika), chain: [base64(middle)] }, { address, certificate: base64(erika), chain: [] }, { address, certificate: base64(middle), chain: [] }]
  assert.deepEqual(await checkRecipients({ entries: [{ ...entries[0], address: VICTIM }], authorities: [base64(ca)], now: Date.now() }), [false])
  assert.deepEqual(await checkRecipients({ entries, ...context() }), [true, false, false])
  assert.deepEqual(await checkRecipients({ entries, authorities: [], now: Date.now() }), [false, false, false])
  assert.deepEqual(await checkRecipients({ entries, authorities: [base64(ca)], now: Date.now() + 400 * DAY }), [false, false, false])
})

test('only a self-signed authority can be trusted', () => {
  assert.equal(readAuthority({ file: ca.der }).subject, 'Example Test Root')
  assert.equal(readAuthority({ file: ca.pem }).fingerprint.length, 64)
  const shown = readAuthority({ file: root('Good\u2028Line\u2029\u202eEnd\u200b').der }).subject
  assert.doesNotMatch(shown, /[\u2028\u2029\u202e\u200b]/)
  for (const file of [middle.der, erika.der, Buffer.from('x')]) assert.throws(() => readAuthority({ file }), code('smime_bad_authority'))
})

test('hostile ASN.1 is refused quickly', async () => {
  const nested = Buffer.alloc(200_000)
  for (let i = 0; i < nested.length; i += 2) nested.set([0x30, 0x80], i)
  const many = Buffer.concat([Buffer.from([0x30, 0x84, 0x00, 0x98, 0x96, 0x80]), Buffer.alloc(10_000_000, Buffer.from([0x05, 0x00]))])
  const cut = signCms(erika, DATA).subarray(0, 700)
  const began = performance.now()
  for (const bytes of [nested, many, cut, Buffer.from([0x30, 0x84, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0x30]), crypto.randomBytes(5000)]) {
    assert.equal((await verify(bytes)).verified, false)
    await assert.rejects(openCms({ cms: bytes, own: [own(erika)], ...context() }))
    await assert.rejects(importPkcs12({ file: bytes, password: 'pw', passphrase: PASS }), code('smime_bad_file'))
  }
  assert.ok(performance.now() - began < 5000)
})
