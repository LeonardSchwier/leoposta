import { createSmtpTransporter, saveToSentFolder } from '../imap.js'
import { sentHolds } from '../sentCopy.js'
import { classifySendError, isAmbiguousFailure, describeSendError, newMessageId, rejectedOf } from '../sendRetry.js'

export const sendDeps = { transporter: createSmtpTransporter, saveSent: saveToSentFolder, sentHolds, keepForReview: () => {} }

export const isSendOp = (op) => op.kind === 'send'

export function shouldQueueSend(err) {
  return classifySendError(err) === 'transient' && !isAmbiguousFailure(err)
}

export function queueSend(store, { messageData, date = new Date() }) {
  const messageId = messageData.messageId || newMessageId(messageData.from && messageData.from.address)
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

const MAY_BE_SENT = '(not sent again: the server may already have received this mail)'

function giveUp(acct, message, status, lastError) {
  sendDeps.keepForReview(acct, message, { status, lastError })
  return new Error(lastError)
}

async function inSentFolder(acct, message) {
  try {
    return await sendDeps.sentHolds(acct, message.messageId)
  } catch (err) {
    throw new SendWaiting(err)
  }
}

export async function runSendOp(acct, op, store) {
  const { message, date, started } = op.payload
  if (started) {
    if (await inSentFolder(acct, message)) return { messageId: message.messageId }
    throw giveUp(acct, message, 'unknown', `Leoposta stopped while sending ${MAY_BE_SENT}`)
  }
  const sentAt = new Date(date)
  store.setPayload(op.id, { ...op.payload, started: true })
  store.syncToDisk()
  let info
  try {
    info = await sendDeps.transporter(acct).sendMail({ ...message, date: sentAt })
  } catch (err) {
    if (shouldQueueSend(err)) {
      store.setPayload(op.id, op.payload)
      throw new SendWaiting(err)
    }
    if (!isAmbiguousFailure(err)) throw giveUp(acct, message, 'failed', describeSendError(err))
    if (await inSentFolder(acct, message)) return { messageId: message.messageId }
    throw giveUp(acct, message, 'unknown', describeSendError(err, MAY_BE_SENT))
  }
  const rejected = rejectedOf(info)
  const saved = await sendDeps.saveSent(acct, message, { messageId: info.messageId || message.messageId, date: sentAt }).catch(() => false)
  const problems = []
  if (!saved) problems.push('could not save a copy in the Sent folder')
  if (rejected.length) problems.push(`the server refused ${rejected.join(', ')}`)
  if (problems.length) throw new Error(`Sent, but ${problems.join(' and ')}`)
  return info
}
