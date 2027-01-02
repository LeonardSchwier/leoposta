import { expect, test } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { simpleParser } from 'mailparser'
import examples from '../../docs/contracts/formatted-reply.json' with { type: 'json' }
import { deviceTimeout, requireDeviceStack, runDevice } from './android-device'
import { DomUtils, parseDocument } from 'htmlparser2'
import { appendRaw } from './helpers-reading'
import { IMAP_PORT, Mailbox, SMTP_PORT, smtpLog } from './fixtures'
import { addrs } from './helpers-sending'

test('Android explicitly formats a plain reply, clears bold on the answer and sends one threaded quotation without images', async () => {
  test.setTimeout(deviceTimeout(20 * 60_000))
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const writer = new Mailbox('reply-' + run + '@example.test')
  const author = new Mailbox('author-' + run + '@example.test')
  const subject = 'Formatted original ' + run
  const parent = '<original-' + run + '@example.test>'
  const boundary = 'alternative-' + run
  const { sender, original, answer, quoteLines } = examples
  const lines = [
    'From: ' + sender + ' <' + author.email + '>', 'To: ' + writer.email,
    'Message-ID: ' + parent, 'Subject: ' + subject, 'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="' + boundary + '"', '',
    '--' + boundary, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(original.plain).toString('base64'),
    '--' + boundary, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(original.html).toString('base64'), '--' + boundary + '--', ''
  ]
  await appendRaw(writer, 'INBOX', [Buffer.from(lines.join('\r\n'))])
  const [seed] = await writer.messages('INBOX')
  const incoming = await simpleParser(seed.source ?? '')
  expect(incoming.messageId).toBe(parent)
  expect(incoming.text?.trim()).toBe(original.plain)
  expect(incoming.html).toContain(original.html)
  expect(addrs(incoming.from)).toEqual([author.email])
  expect(incoming.from?.value[0]?.name).toBe(sender)
  expect(addrs(incoming.to)).toEqual([writer.email])
  expect(await author.messages('INBOX')).toHaveLength(0)
  const data = Buffer.from(JSON.stringify(examples)).toString('base64url')
  const deliveries = () => smtpLog().filter(entry => entry.from === writer.email)
  expect(deliveries()).toHaveLength(0)
  const checkpoint = 'Verified formatted reply click ' + run
  let transcript = ''
  let submissionsBeforeClick: number | undefined
  let premature = false
  const output = await runDevice({
    observe: {
      output: (chunk: Buffer) => {
        transcript += chunk.toString('utf8')
        if (submissionsBeforeClick === undefined && transcript.includes(checkpoint)) {
          submissionsBeforeClick = deliveries().length
        }
      },
      watch: (app, server) => {
        let tail = ''
        app.on('data', (chunk: Buffer) => {
          if (submissionsBeforeClick !== undefined || server.remotePort !== SMTP_PORT) return
          const text = tail + chunk.toString('ascii').toUpperCase()
          if (text.includes('MAIL FROM:')) premature = true
          tail = text.slice(-10)
        })
      },
    },
    name: 'FormattedReplyDeviceTest', provider: IMAP_PORT, port: 'tcp:19973', certificate: 'richReplyCert',
    smtp: { provider: SMTP_PORT, port: 'tcp:19464' },
    args: ['-e', 'richReplyRun', run, '-e', 'richReplyPin', pin, '-e', 'richReplyData', data]
  })
  expect(output.split(checkpoint)).toHaveLength(2)
  expect(submissionsBeforeClick).toBe(0)
  expect(premature).toBe(false)
  expect(output).toContain('Verified formatted reply ' + run)
  const submissions = deliveries()
  expect(submissions).toHaveLength(1)
  expect(submissions[0].to).toEqual([author.email])
  async function verify(source: string) {
    const mail = await simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true })
    expect(addrs(mail.from)).toEqual([writer.email])
    expect(addrs(mail.to)).toEqual([author.email])
    expect(addrs(mail.cc)).toEqual([])
    expect(addrs(mail.bcc)).toEqual([])
    expect(mail.headers.has('bcc')).toBe(false)
    expect(mail.subject).toBe('Re: ' + subject)
    expect(mail.messageId).toBeTruthy()
    expect(mail.messageId).not.toBe(parent)
    expect(mail.inReplyTo).toBe(parent)
    expect([mail.references].flat()).toEqual([parent])
    expect(mail.attachments).toHaveLength(0)
    expect(mail.headers.get('content-type')).toMatchObject({ value: 'multipart/alternative' })
    const plain = mail.text?.replaceAll('\r\n', '\n').trimEnd() ?? ''
    expect(plain.split('\n\n')[0]).toBe(answer)
    expect(plain.split(answer)).toHaveLength(2)
    expect(plain.split('\n').filter(line => line.startsWith('>'))).toEqual(quoteLines)
    expect(plain).not.toContain(original.plain)
    expect(plain).not.toContain(original.excluded)
    if (!mail.html) throw Error('Missing HTML alternative')
    const html = mail.html
    expect(html).not.toContain(original.excluded)
    expect(html).not.toMatch(/<(?:img|script|iframe|style|object|embed|link|svg)\b|\bsrc=|url\s*\(/i)
    const doc = parseDocument(html)
    const { getElementsByTagName: tags, textContent } = DomUtils
    const text = textContent(doc).trim()
    expect(text.startsWith(answer)).toBe(true)
    expect(text.split(answer)).toHaveLength(2)
    expect(text).toContain(sender)
    expect(DomUtils.findAll(element => element.name === 'img' ||
      Object.keys(element.attribs).some(key => /^(src|srcset|style|on.*)$/i.test(key)), doc.children)).toHaveLength(0)
    const quotes = tags('blockquote', doc.children)
    expect(quotes).toHaveLength(2)
    const quote = quotes[0]
    expect(textContent(quote)).not.toContain(answer)
    expect(tags('strong', doc.children)).toHaveLength(1)
    const emphasis = tags('strong', quote.children)
    expect(emphasis).toHaveLength(1)
    expect(textContent(emphasis[0])).toBe(original.bold)
    expect(tags('a', doc.children)).toHaveLength(1)
    const links = tags('a', quote.children)
    expect(links).toHaveLength(1)
    expect(links[0].attribs.href).toBe(original.url)
    expect(textContent(links[0])).toBe(original.link)
    const lists = tags('ul', quote.children)
    expect(lists).toHaveLength(1)
    expect(tags('li', lists[0].children, false).map(item => textContent(item).trim())).toEqual(original.items)
    const nested = tags('blockquote', quote.children)
    expect(nested).toHaveLength(1)
    expect(textContent(nested[0]).trim()).toBe(original.nested)
    return { id: mail.messageId, plain, html }
  }
  const wire = await verify(submissions[0].raw)
  const inbox = await author.messages('INBOX')
  expect(inbox).toHaveLength(1)
  expect(await verify(inbox[0].source ?? '')).toEqual(wire)
  const sent = await writer.messages('Sent')
  expect(sent).toHaveLength(1)
  expect(sent[0].flags).toContain('\\Seen')
  expect(await verify(sent[0].source ?? '')).toEqual(wire)
  const originals = await writer.messages('INBOX')
  expect(originals).toHaveLength(1)
  expect(originals[0].uid).toBe(seed.uid)
  expect(originals[0].source).toBe(seed.source)
  expect(deliveries()).toHaveLength(1)
})
