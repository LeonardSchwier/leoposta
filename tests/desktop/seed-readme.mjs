import { ImapFlow } from 'imapflow'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'

const [base, token] = process.argv.slice(2)
if (!base || !token) {
  console.error('usage: seed-readme.mjs <backend-url> <token>')
  process.exit(2)
}
const SID = Number(process.env.E2E_STACK_ID || 0)
const IMAP_PORT = 3143 + 10 * SID
const SMTP_PORT = 3587 + 10 * SID
const DAV_PORT = 5233 + 10 * SID
const me = 'erika@example.test'
const PASS = 'pass'
const AUTH = 'Basic ' + Buffer.from(`${me}:${PASS}`).toString('base64')

const day = 86_400_000
const ago = (days, hours = 0) => new Date(Date.now() - days * day - hours * 3_600_000)
const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
const stamp = (d) => `${ymd(d)}T${pad(d.getHours())}${pad(d.getMinutes())}00`
const at = (offset, hour = 10, minutes = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hour, minutes, 0, 0); return d }

function invoicePdf() {
  const line = (size, x, y, text) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`
  const content = [
    line(22, 50, 780, 'Invoice 2026-12'), line(11, 50, 755, 'Example Corp, 1 Example Street, Sampletown'), line(11, 50, 725, 'Billed to: Erika Muster'),
    '50 700 m 545 700 l S', line(11, 50, 680, 'Item'), line(11, 450, 680, 'Amount'), '50 670 m 545 670 l S',
    line(11, 50, 648, 'Hosting, December'), line(11, 450, 648, '24.00 EUR'), line(11, 50, 626, 'Domain renewal'), line(11, 450, 626, '12.00 EUR'),
    line(11, 50, 604, 'Support, 2 hours'), line(11, 450, 604, '90.00 EUR'), '50 590 m 545 590 l S',
    line(13, 50, 566, 'Total'), line(13, 450, 566, '126.00 EUR'), line(11, 50, 525, 'Please pay within 14 days. Thank you.')
  ].join('\n') + '\n'
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${content.length}>>\nstream\n${content}endstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'
  ]
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const RECEIVED = 'Received: from mx.example.test (mx.example.test [192.0.2.10]) by imap.example.test with ESMTPS; Mon, 1 Dec 2026 08:00:00 +0100'
const trusted = (extra) => [RECEIVED, `Authentication-Results: imap.example.test; ${extra}`]

const inviteStart = at(3, 10)
const inviteEnd = at(3, 11, 30)
const invite = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example Corp//Planner//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT',
  'UID:readme-planning@example.test', 'SEQUENCE:0', `DTSTAMP:${stamp(ago(1))}Z`,
  `DTSTART:${stamp(inviteStart)}`, `DTEND:${stamp(inviteEnd)}`, 'SUMMARY:Quarterly planning', 'LOCATION:Room 4',
  'ORGANIZER;CN=Olga Organizer:mailto:olga@example.test',
  'ATTENDEE;CN=Olga Organizer;PARTSTAT=ACCEPTED:mailto:olga@example.test',
  `ATTENDEE;CN=Erika Muster;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${me}`,
  'END:VEVENT', 'END:VCALENDAR'
].join('\r\n')

const mails = [
  { when: ago(0, 1), unread: true, from: 'Olga Organizer <olga@example.test>', subject: 'Invitation: Quarterly planning', headers: trusted('spf=pass smtp.mailfrom=example.test; dkim=pass header.d=example.test; dmarc=pass header.from=example.test'),
    text: 'Hi Erika,\n\nplease join the quarterly planning. Agenda and numbers are in the invitation.\n\nOlga', icalEvent: { method: 'REQUEST', content: invite } },
  { when: ago(0, 3), unread: true, flagged: true, from: 'Shop <orders@shop.example.test>', subject: 'Your order has shipped', headers: [...trusted('spf=pass; dkim=pass header.d=shop.example.test; dmarc=pass'), 'List-Unsubscribe: <https://shop.example.test/unsubscribe?u=1>, <mailto:leave@shop.example.test>'],
    html: '<div style="font-family:Georgia;background:#fff3e0;padding:20px"><h2 style="color:#b34700">Your order is on its way</h2><p>Hello Erika, your parcel <b>#48213</b> left our warehouse.</p><table><tr><th>Item</th><th>Qty</th></tr><tr><td>Tea sampler</td><td>2</td></tr><tr><td>Ceramic cup</td><td>1</td></tr></table><p><a href="https://shop.example.test/track?utm_source=mail&id=48213">Track your parcel</a></p><img src="https://track.example.test/open/48213.gif" width="1" height="1"></div>' },
  { when: ago(0, 6), unread: true, from: '"service@payments.example.test" <x7f2@mailer.example.test>', subject: 'Security alert: confirm your account today', headers: [RECEIVED, 'Authentication-Results: imap.example.test; spf=fail smtp.mailfrom=mailer.example.test; dkim=none; dmarc=fail header.from=mailer.example.test'],
    html: '<p>Your account will be closed in 24 hours.</p><p><a href="https://account-check.example.net/login?session=7">https://payments.example.test/verify</a></p>' },
  { when: ago(1, 2), from: 'Max Muster <max@example.test>', cc: 'anna@example.test', subject: 'Lunch on Friday?', headers: trusted('spf=pass; dkim=pass header.d=example.test; dmarc=pass'),
    text: 'Hi Erika,\n\nare you free for lunch on Friday? The new place near the station has a good lunch menu.\n\nMax' },
  { when: ago(1, 7), from: 'Billing <billing@example.test>', subject: 'Invoice December', headers: trusted('spf=pass; dkim=pass header.d=example.test; dmarc=pass'),
    text: 'Please find the invoice for December attached.', attachments: [{ filename: 'invoice-2026-12.pdf', content: invoicePdf(), contentType: 'application/pdf' }] },
  { when: ago(2), flagged: true, from: 'Anna Beispiel <anna@example.test>', subject: 'Photos from the weekend', text: 'The photos from our trip are finally sorted. I will send the album link tomorrow.' },
  { when: ago(3), from: 'Team Calendar <calendar@example.test>', subject: 'Reminder: dentist appointment on Thursday', text: 'This is a reminder of your appointment on Thursday at 09:30.' },
  { when: ago(4), from: 'Max Muster <max@example.test>', subject: 'Re: Train tickets', text: 'Booked. The tickets are in the shared folder.' },
  { when: ago(6), from: 'Library <service@library.example.test>', subject: 'Your books are due next week', text: 'Three items are due on Monday. You can renew them online.' },
  { when: ago(9), from: 'Anna Beispiel <anna@example.test>', subject: 'Birthday dinner', text: 'We booked a table for eight. Please tell me about allergies.' },
]

const imap = new ImapFlow({ host: '127.0.0.1', port: IMAP_PORT, secure: false, auth: { user: me, pass: PASS }, logger: false })
await imap.connect()
for (const m of [...mails].reverse()) {
  const raw = await new MailComposer({
    from: m.from, to: `Erika Muster <${me}>`, cc: m.cc, subject: m.subject, date: m.when, text: m.text, html: m.html,
    headers: Object.fromEntries((m.headers || []).map((h) => [h.slice(0, h.indexOf(':')), h.slice(h.indexOf(':') + 1).trim()])),
    icalEvent: m.icalEvent, attachments: m.attachments
  }).compile().build()
  const flags = [...(m.unread ? [] : ['\\Seen']), ...(m.flagged ? ['\\Flagged'] : [])]
  await imap.append('INBOX', raw, flags, m.when)
}
await imap.logout()

const dav = async (method, path, body, headers = {}) => {
  const r = await fetch(`http://127.0.0.1:${DAV_PORT}${path}`, { method, body, headers: { Authorization: AUTH, ...headers } })
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${(await r.text()).slice(0, 200)}`)
}
const root = `/${encodeURIComponent(me)}/`
await dav('PROPFIND', root, undefined, { Depth: '0' })
await dav('MKCALENDAR', `${root}personal/`, `<?xml version="1.0" encoding="utf-8"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Personal</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`, { 'Content-Type': 'application/xml' })
await dav('MKCOL', `${root}people/`, `<?xml version="1.0" encoding="utf-8"?><d:mkcol xmlns:d="DAV:" xmlns:cr="urn:ietf:params:xml:ns:carddav"><d:set><d:prop><d:resourcetype><d:collection/><cr:addressbook/></d:resourcetype><d:displayname>People</d:displayname></d:prop></d:set></d:mkcol>`, { 'Content-Type': 'application/xml' })

const events = [
  ['Team standup', 1, 9, 30, 0.5], ['Dentist', 2, 9, 30, 0.75], ['Lunch with Max', 4, 12, 30, 1.5], ['Piano lesson', 6, 17, 0, 1], ['Project review', 8, 14, 0, 1],
  ['Book club', 11, 19, 0, 2], ['Workshop day', 14, 9, 0, 6], ['Train to Hamburg', 17, 8, 10, 3], ['Birthday dinner', 21, 19, 30, 3], ['Yoga', 24, 18, 0, 1],
  ['Spring cleaning', -5, 10, 0, 3], ['Concert', -12, 20, 0, 2.5], ['Team offsite', -20, 9, 0, 8]
]
let n = 0
for (const [title, off, h, m, hours] of events) {
  const start = at(off, h, m)
  const end = new Date(start.getTime() + hours * 3_600_000)
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//readme//EN', 'BEGIN:VEVENT', `UID:readme-${n}@example.test`, `DTSTAMP:${stamp(new Date())}Z`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`, `SUMMARY:${title}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
  await dav('PUT', `${root}personal/readme-${n++}.ics`, ics, { 'Content-Type': 'text/calendar; charset=utf-8' })
}
const year = new Date().getFullYear()
const yearly = [['New Year\'s Day', 0, 1], ['Spring festival', 3, 12], ['Summer holiday', 6, 20], ['Anna\'s wedding', 8, 5], ['Autumn market', 9, 17], ['Family weekend', 11, 20]]
for (const [title, month, dom] of yearly) {
  const d = new Date(year, month, dom)
  const next = new Date(year, month, dom + 1)
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//readme//EN', 'BEGIN:VEVENT', `UID:readme-${n}@example.test`, `DTSTAMP:${stamp(new Date())}Z`, `DTSTART;VALUE=DATE:${ymd(d)}`, `DTEND;VALUE=DATE:${ymd(next)}`, `SUMMARY:${title}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
  await dav('PUT', `${root}personal/readme-${n++}.ics`, ics, { 'Content-Type': 'text/calendar; charset=utf-8' })
}
const people = [['Anna Beispiel', 'anna@example.test', '+49 30 1234 5678'], ['Max Muster', 'max@example.test', '+49 40 2345 6789'], ['Olga Organizer', 'olga@example.test', '+49 89 3456 7890'], ['Library Service', 'service@library.example.test', '']]
for (const [i, [name, email, phone]] of people.entries()) {
  const vcf = ['BEGIN:VCARD', 'VERSION:3.0', `UID:readme-person-${i}`, `FN:${name}`, `EMAIL:${email}`, ...(phone ? [`TEL:${phone}`] : []), 'END:VCARD', ''].join('\r\n')
  await dav('PUT', `${root}people/readme-person-${i}.vcf`, vcf, { 'Content-Type': 'text/vcard; charset=utf-8' })
}

const res = await fetch(`${base}/api/accounts`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-leoposta-token': token },
  body: JSON.stringify({
    name: 'Erika Muster', email: me,
    imapHost: '127.0.0.1', imapPort: IMAP_PORT, imapTls: false, smtpHost: '127.0.0.1', smtpPort: SMTP_PORT, smtpTls: false,
    imapUser: me, imapPass: PASS, smtpUser: me, smtpPass: PASS, davUrl: `http://127.0.0.1:${DAV_PORT}/${encodeURIComponent(me)}/`
  })
})
if (res.status !== 200) { console.error(`POST /api/accounts -> ${res.status} ${await res.text()}`); process.exit(1) }
console.log(me)
