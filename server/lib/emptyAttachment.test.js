import test from 'node:test'
import assert from 'node:assert/strict'
import { simpleParser } from 'mailparser'

const mail = (body) => Buffer.from([
  'From: erika@example.test', 'Subject: Files', 'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"', '',
  '--b1', 'Content-Type: text/plain', '', 'See files.',
  '--b1', 'Content-Type: text/plain; name="empty.txt"',
  'Content-Disposition: attachment; filename="empty.txt"', '', ...body,
  '--b1--', '',
].join('\r\n'))

const content = async (body) => (await simpleParser(mail(body))).attachments[0].content.toString('latin1')

test('an empty attachment has no bytes: the line break before a delimiter belongs to the delimiter', async () => {
  assert.equal(await content(['']), '')
})

test('an attachment that holds one line break keeps it', async () => {
  assert.equal(await content(['', '']), '\r\n')
})
