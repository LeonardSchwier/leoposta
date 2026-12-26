import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import MimeNode from 'nodemailer/lib/mime-node/index.js'

const NO_ACCESS = { disableFileAccess: true, disableUrlAccess: true }

export const smtpTransport = (options) => nodemailer.createTransport({ ...options, ...NO_ACCESS })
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
