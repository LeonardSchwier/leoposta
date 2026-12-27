import { createSmtpTransporter, saveToSentFolder } from '../imap.js'
import { sentHolds } from '../sentCopy.js'
import { isUnreachable } from './read.js'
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
    payload: { message: { ...messageData, messageId }, date: date.toISOString(), tracked: true }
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

function giveUp(acct, op, store, verdict) {
  const { message } = op.payload
  try {
    sendDeps.keepForReview(acct, message, verdict)
  } catch (err) {
    console.error('[send] the mail could not be put into Scheduled mail yet:', err?.message)
    store.setPayload(op.id, { ...op.payload, verdict })
    return new SendWaiting(verdict.lastError)
  }
  return new Error(verdict.lastError)
}

async function foundInSent(acct, op, store, lastError) {
  let recheck = false
  try {
    if (await sendDeps.sentHolds(acct, op.payload.message.messageId)) return { messageId: op.payload.message.messageId }
  } catch (err) {
    if (isUnreachable(err)) throw new SendWaiting(err)
    recheck = true
  }
  throw giveUp(acct, op, store, { status: 'unknown', lastError, ...(recheck ? { recheck } : {}) })
}

export async function runSendOp(acct, op, store) {
  const { message, date, started, tracked, verdict } = op.payload
  if (verdict) throw giveUp(acct, op, store, verdict)
  if (started || !tracked) return foundInSent(acct, op, store, `Leoposta stopped while sending ${MAY_BE_SENT}`)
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
    if (!isAmbiguousFailure(err)) throw giveUp(acct, op, store, { status: 'failed', lastError: describeSendError(err) })
    return foundInSent(acct, { ...op, payload: { ...op.payload, started: true } }, store, describeSendError(err, MAY_BE_SENT))
  }
  const rejected = rejectedOf(info)
  const saved = await sendDeps.saveSent(acct, message, { messageId: info.messageId || message.messageId, date: sentAt }).catch(() => false)
  const problems = []
  if (!saved) problems.push('could not save a copy in the Sent folder')
  if (rejected.length) problems.push(`the server refused ${rejected.join(', ')}`)
  if (problems.length) throw new Error(`Sent, but ${problems.join(' and ')}`)
  return info
}
