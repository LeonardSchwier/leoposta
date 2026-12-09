import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findProblems, isFictionalEmail, parseDenylist } from './check-pii.mjs'
import { armorLine, PRIVATE_KEY_BLOCK } from '../server/lib/armor.js'
import { linearTime, describeTiming } from '../server/testing/linearTime.js'

const kinds = (text, opts) => findProblems('f.txt', text, opts).map((p) => p.kind)

test('fictional addresses on reserved domains pass; real-looking ones on real domains do not', () => {
  for (const ok of ['erika@example.test', 'a@x.test', 'max@dav.example.test', 'bob@example.com', 'x@sub.example.org', 'n@host.invalid', 'u@foo.localhost', 'q@demo.example',
    '26824990+LeonardSchwier@users.noreply.github.com', 'noreply@github.com', 'support@github.com', 'noreply@anthropic.com', 'vibe@mistral.ai', '49699333+dependabot[bot]@users.noreply.github.com']) {
    assert.equal(isFictionalEmail(ok), true, ok)
  }
  for (const bad of ['someone@github.com', 'someone@mistral.ai', 'someone@gmail.com', 'jane@doe.com', 'j@x.com', 'erika@mailbox.org', 'a@b.cd', 'x@example.com.evil.net', 'x@notexample.com']) {
    assert.equal(isFictionalEmail(bad), false, bad)
  }
  assert.deepEqual(kinds('contact: someone@gmail.com'), ['email'])
  assert.deepEqual(kinds('logo@2x.png and icon@3x.webp are file names'), [])
})

test('mail and DAV hosts must be fictional', () => {
  assert.deepEqual(kinds('imapHost: "imap.example.test", dav: "https://dav.example.test/"'), [])
  assert.deepEqual(kinds('imapHost: "imap.mailbox.org"'), ['host'])
  assert.deepEqual(kinds('url = https://caldav.fastmail.com/dav/'), ['host'])
  assert.deepEqual(kinds('smtp.gmail.com:587'), ['host'])
})

test('a private key with content is found; a bare header (a test string) is not', () => {
  const key = armorLine('BEGIN', PRIVATE_KEY_BLOCK) + '\n\nxVgEZ' + 'A'.repeat(120) + '\n=abcd\n' + armorLine('END', PRIVATE_KEY_BLOCK)
  assert.deepEqual(kinds(key), ['private-key'])
  assert.deepEqual(kinds('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA' + 'B'.repeat(80) + '\n-----END OPENSSH PRIVATE KEY-----'), ['private-key'])
  assert.deepEqual(kinds(`fs.writeFileSync(f, '${armorLine('BEGIN', PRIVATE_KEY_BLOCK)}')`), [])
})

test('the denylist (owner identifiers from a CI secret) matches case-insensitively, and the report does not repeat the value', () => {
  const deny = ['Real Name', 'real.host.invalid-provider']
  const found = findProblems('f.txt', 'Signed: real name\nserver REAL.HOST.INVALID-PROVIDER', { deny })
  assert.deepEqual(found.map((p) => [p.kind, p.line]), [['denylist', 1], ['denylist', 2]])
  for (const p of found) assert.doesNotMatch(p.detail, /real name|real\.host/i, 'the secret itself is never printed')
  assert.deepEqual(kinds('nothing here', { deny: ['', '  '] }), [], 'empty entries are ignored')
})

test('code, file names and package versions are not mistaken for hosts or addresses', () => {
  assert.deepEqual(kinds('see tests/e2e-real/mail.spec.ts and server/lib/dav.test.js'), [])
  assert.deepEqual(kinds('if (mail.subject.toLowerCase() && mail.text.length > 0) mail.html.length'), [])
  assert.deepEqual(kinds('"fake-indexeddb@6.2.7" and leoforma@v0.1.1 and src-tauri/src/mail.rs'), [])
  assert.deepEqual(kinds('imap.mailbox.org and dav.provider.de'), ['host', 'host'])
})

test('an armor header in a help text is not a key, even with long code after it', () => {
  const svelte = '<p>Paste the key (<code>-----BEGIN PGP PRIVATE KEY-----</code>): it decrypts</p>\n' + Array.from({ length: 40 }, (_, i) => `  const v${i} = someFunctionNameThatIsLong${i}ByDesignAndKeepsGoingForAWhile(argumentNumber${i})`).join('\n')
  assert.deepEqual(kinds(svelte), [])
})

test('the denylist comes from PII_DENYLIST and the local file; comments and blank lines are ignored', () => {
  assert.deepEqual(parseDenylist('Erika Real\n', '# my identifiers\n\nreal.provider.invalid\n  \n'), ['Erika Real', 'real.provider.invalid'])
  assert.deepEqual(parseDenylist(undefined, undefined), [])
})

test('a long run without an address is scanned in linear time', () => {
  assert.deepEqual(kinds('9'.repeat(200_000) + '!'), [])
  const r = linearTime((n) => { const s = '9'.repeat(n) + '!'; return () => kinds(s) })
  assert.ok(r.ok, `the scan is not linear: ${describeTiming(r)}`)
})
