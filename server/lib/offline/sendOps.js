import { createSmtpTransporter, saveToSentFolder } from '../imap.js'
import { classifySendError, isAmbiguousFailure, describeSendError, newMessageId, rejectedOf } from '../sendRetry.js'

export const sendDeps = { transporter: createSmtpTransporter, saveSent: saveToSentFolder }

export const isSendOp = (op) => op.kind === 'send'

export function shouldQueueSend(err) {
  return classifySendError(err) === 'transient' && !isAmbiguousFailure(err)
}

export function queueSend(store, { messageData, date = new Date() }) {
  const messageId = newMessageId(messageData.from && messageData.from.address)
  store.enqueue({
    kind: 'send', folder: 'Outbox', uid: 0,
    payload: { message: { ...messageData, messageId }, date: date.toISOString() }
  })
  return messageId
}

export class SendWaiting extends Error {
  constructor(cause) {
    super(describeSendError(cause))
    this.name = 'SendWaiting'
    this.cause = cause
  }
}

export const isSendWaiting = (err) => err instanceof SendWaiting

export async function runSendOp(acct, op) {
  const { message, date } = op.payload
  const sentAt = new Date(date)
  let info
  try {
    info = await sendDeps.transporter(acct).sendMail({ ...message, date: sentAt })
  } catch (err) {
    if (shouldQueueSend(err)) throw new SendWaiting(err)
    throw new Error(isAmbiguousFailure(err)
      ? `${describeSendError(err)} (not sent again: the server may already have received this mail)`
      : describeSendError(err))
  }
  const rejected = rejectedOf(info)
  const saved = await sendDeps.saveSent(acct, message, { messageId: info.messageId || message.messageId, date: sentAt }).catch(() => false)
  const problems = []
  if (!saved) problems.push('could not save a copy in the Sent folder')
  if (rejected.length) problems.push(`the server refused ${rejected.join(', ')}`)
  if (problems.length) throw new Error(`Sent, but ${problems.join(' and ')}`)
  return info
}
