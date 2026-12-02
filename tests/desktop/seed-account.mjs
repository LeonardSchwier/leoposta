// Seeds a fresh mailbox on the real-stack Dovecot with one message and
// configures it as the only account of a running Leoposta backend.
//
//   node tests/desktop/seed-account.mjs <backend-url> <token> <subject> <body> [pdf]
//
// With "pdf" the message carries square.pdf (server/fixtures/pdf.js) and the
// same PDF encrypted to a new key, square.pdf.gpg; the key is stored as the
// account's PGP key, so the preview can decrypt it.
//
// Ports follow tests/stack/stack.sh (+10 * E2E_STACK_ID). Prints the address.
import { ImapFlow } from 'imapflow'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import { squarePdf } from '../../server/fixtures/pdf.js'
import { makeKey, encryptFile } from '../../server/fixtures/pgpMail.js'

const [base, token, subject, body, withPdf] = process.argv.slice(2)
if (!base || !token || !subject || !body) {
  console.error('usage: seed-account.mjs <backend-url> <token> <subject> <body>')
  process.exit(2)
}
const SID = Number(process.env.E2E_STACK_ID || 0)
const IMAP_PORT = 3143 + 10 * SID
const SMTP_PORT = 3587 + 10 * SID
const DAV_PORT = 5233 + 10 * SID
const email = `desk${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}@example.test`

const imap = new ImapFlow({ host: '127.0.0.1', port: IMAP_PORT, secure: false, auth: { user: email, pass: 'pass' }, logger: false })
await imap.connect()
const key = withPdf === 'pdf' ? await makeKey({ email }) : null
const attachments = key
  ? [
      { filename: 'square.pdf', content: squarePdf(), contentType: 'application/pdf' },
      { filename: 'square.pdf.gpg', content: await encryptFile(squarePdf(), key.publicKey), contentType: 'application/octet-stream' }
    ]
  : []
const raw = await new MailComposer({ from: 'Sender <sender@example.test>', to: email, subject, text: body, attachments }).compile().build()
await imap.append('INBOX', raw, [])
await imap.logout()

const res = await fetch(`${base}/api/accounts`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-leoposta-token': token },
  body: JSON.stringify({
    name: 'desktop smoke', email,
    imapHost: '127.0.0.1', imapPort: IMAP_PORT, imapTls: false,
    smtpHost: '127.0.0.1', smtpPort: SMTP_PORT, smtpTls: false,
    imapUser: email, imapPass: 'pass', smtpUser: email, smtpPass: 'pass',
    davUrl: `http://127.0.0.1:${DAV_PORT}/${encodeURIComponent(email)}/`
  })
})
if (res.status !== 200) {
  console.error(`POST /api/accounts -> ${res.status} ${await res.text()}`)
  process.exit(1)
}
if (key) {
  const put = await fetch(`${base}/api/pgp`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-leoposta-token': token, 'x-account': email },
    body: JSON.stringify({ privateAsc: key.privateKey })
  })
  if (put.status !== 200) {
    console.error(`PUT /api/pgp -> ${put.status} ${await put.text()}`)
    process.exit(1)
  }
}
console.log(email)
