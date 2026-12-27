import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import MimeNode from 'nodemailer/lib/mime-node/index.js'

const NO_ACCESS = { disableFileAccess: true, disableUrlAccess: true }

function reportBodyStart(mail, done) {
  const read = mail.message.createReadStream.bind(mail.message)
  mail.message.createReadStream = (options) => {
    const stream = read(options)
    const pipe = stream.pipe.bind(stream)
    stream.pipe = (...args) => {
      mail.data.onBodyStart?.()
      return pipe(...args)
    }
    return stream
  }
  done()
}

export function smtpTransport(options) {
  const transporter = nodemailer.createTransport({ ...options, ...NO_ACCESS })
  const send = transporter.sendMail.bind(transporter)
  transporter.use('stream', reportBodyStart)
  transporter.sendMail = async (mail) => {
    let bodyStarted = false
    try {
      return await send({ ...mail, onBodyStart: () => { bodyStarted = true } })
    } catch (err) {
      if (err && typeof err === 'object') err.bodyStarted = bodyStarted
      throw err
    }
  }
  return transporter
}
export const composeMail = (mail) => new MailComposer({ ...mail, ...NO_ACCESS }).compile()
export const mimeNode = (contentType, options) => new MimeNode(contentType, { ...options, ...NO_ACCESS })

export class MailInputError extends Error {
  constructor(field, message = `${field} must be text`, code = 'bad_mail_field') {
    super(message)
    this.name = 'MailInputError'
    this.status = 400
    this.code = code
  }
}

const isText = (v) => v === undefined || v === null || typeof v === 'string'

export function assertMailText({ body, bodyHtml, attachments } = {}) {
  if (!isText(body)) throw new MailInputError('body')
  if (!isText(bodyHtml)) throw new MailInputError('bodyHtml')
  if (!Array.isArray(attachments)) return
  for (const a of attachments) {
    if (typeof a?.content !== 'string') throw new MailInputError('Attachment content')
  }
}
