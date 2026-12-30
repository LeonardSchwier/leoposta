import express, { Router } from 'express'
import { attachmentSource } from './mail.js'
import { buildMessageData, isRequestId } from './send.js'
import { coveredPart } from '../lib/protectedMail.js'
import { findCalendarPart, readInvitation, findByUid, describeStored, planAdd, planReply, planRemove, PARTSTATS } from '../lib/invitation.js'
import { davRequest, resolveDavBase, joinDavPath, extractDataBlocks, isDavConfigured, davErrorResponse, decodeXmlText } from '../lib/dav.js'
import { createSmtpTransporter } from '../lib/imap.js'
import { accepted, digestOf, sendOnce, SendUnsure } from '../lib/deliveries.js'
import { invalidateAccountDavCache } from '../lib/state.js'
import { uidText } from '../lib/ics.js'
import { targetHrefs, atUidName } from '../lib/davNames.js'

const router = Router()
const MAX_CALENDAR = 1024

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function calendarParam(req) {
  const c = req.query.calendar
  if (c === undefined || c === '') return ''
  return typeof c === 'string' && c.length <= MAX_CALENDAR ? c : null
}

async function loadInvitation(req) {
  const src = await attachmentSource(req)
  if (src.error) return src
  const ics = findCalendarPart(await coveredPart(src.parsed, src.source))
  const inv = ics ? readInvitation(ics, [src.acct.email]) : null
  if (!inv) return { status: 404, error: 'no_invitation' }
  return { acct: src.acct, parsed: src.parsed, ics, inv, sender: src.parsed.from?.value?.[0]?.address || '' }
}

async function findStored(acct, calendar, { uid, recurrenceId }) {
  const basePath = (await resolveDavBase(acct, 'calendar')).basePath
  const report = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
    <c:prop-filter name="UID"><c:text-match collation="i;octet">${xmlEscape(uidText(uid))}</c:text-match></c:prop-filter>
  </c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`
  const r = await davRequest('REPORT', joinDavPath(basePath, calendar) + '/', report, null, acct, 1)
  const found = extractDataBlocks(r.body, 'calendar-data').map((b) => ({ href: b.href, etag: b.etag, ics: decodeXmlText(b.body) }))
  return findByUid(found, uid, acct.email, recurrenceId)
}

function describe({ inv, ics, acct, sender }, stored) {
  return describeStored({ inv, ics, stored, ownAddress: acct.email, sender })
}

function needsConfirmation(req, res, ctx, stored) {
  if (req.query.confirm === '1' || !describe(ctx, stored)?.conflict) return false
  res.status(409).json({ error: 'This would replace or remove a different event in your calendar. Open the mail again and confirm it.', code: 'calendar_conflict' })
  return true
}

async function apply(acct, calendar, uid, plan, stored) {
  if (!plan) return
  const condition = !plan.href ? { 'If-None-Match': '*' } : stored?.etag ? { 'If-Match': `"${stored.etag}"` } : {}
  if (plan.op === 'delete') {
    await davRequest('DELETE', plan.href, null, null, acct, undefined, condition)
  } else {
    const basePath = (await resolveDavBase(acct, 'calendar')).basePath
    const targets = plan.href ? [plan.href] : targetHrefs(joinDavPath(basePath, calendar), uid, '.ics')
    await atUidName(targets, (path) => davRequest('PUT', path, plan.ics, 'text/calendar; charset=utf-8', acct, undefined, condition))
  }
  invalidateAccountDavCache(acct.id)
}

function davFail(res, err, acct) {
  if (err.davStatus === 412) return res.status(409).json({ error: 'The calendar changed meanwhile. Open the invitation again.', code: 'calendar_conflict' })
  const r = davErrorResponse(err, acct, 'CalDAV')
  if (r.status >= 500) console.error('[invitation] CalDAV error:', err && err.message)
  res.status(r.status).json({ error: r.error, code: r.code })
}

async function begin(req, res, { needCalendar }) {
  const calendar = calendarParam(req)
  if (calendar === null) { res.status(400).json({ error: 'invalid calendar' }); return null }
  const loaded = await loadInvitation(req)
  if (loaded.error) { res.status(loaded.status).json({ error: loaded.error }); return null }
  const dav = !!calendar && isDavConfigured(loaded.acct)
  if (needCalendar && !dav) { res.status(400).json({ error: 'Set up a calendar (CalDAV) in Preferences first.', code: 'no_calendar' }); return null }
  return { ...loaded, calendar, dav }
}

router.get('/message/:id/invitation', async (req, res) => {
  let ctx = null
  try {
    ctx = await begin(req, res, { needCalendar: false })
    if (!ctx) return
    const stored = ctx.dav ? await findStored(ctx.acct, ctx.calendar, ctx.inv) : null
    res.json({ invitation: ctx.inv, stored: describe(ctx, stored), calendar: ctx.dav })
  } catch (err) {
    davFail(res, err, ctx && ctx.acct)
  }
})

router.post('/message/:id/invitation/add', async (req, res) => {
  let ctx = null
  try {
    ctx = await begin(req, res, { needCalendar: true })
    if (!ctx) return
    const stored = await findStored(ctx.acct, ctx.calendar, ctx.inv)
    if (needsConfirmation(req, res, ctx, stored)) return
    const plan = planAdd({ ics: ctx.ics, ownAddress: ctx.acct.email, stored })
    if (!plan) return res.status(400).json({ error: 'the invitation has no event to store' })
    await apply(ctx.acct, ctx.calendar, ctx.inv.uid, plan, stored)
    res.json({ success: true, stored: describe(ctx, await findStored(ctx.acct, ctx.calendar, ctx.inv)) })
  } catch (err) {
    davFail(res, err, ctx && ctx.acct)
  }
})

router.post('/message/:id/invitation/remove', async (req, res) => {
  let ctx = null
  try {
    ctx = await begin(req, res, { needCalendar: true })
    if (!ctx) return
    const stored = await findStored(ctx.acct, ctx.calendar, ctx.inv)
    let plan
    try {
      plan = planRemove({ inv: ctx.inv, stored })
    } catch (e) {
      if (e instanceof Error && /cancellation/.test(e.message)) return res.status(400).json({ error: e.message })
      throw e
    }
    if (needsConfirmation(req, res, ctx, stored)) return
    await apply(ctx.acct, ctx.calendar, ctx.inv.uid, plan, stored)
    res.json({ success: true, stored: null })
  } catch (err) {
    davFail(res, err, ctx && ctx.acct)
  }
})

router.post('/message/:id/invitation/reply', express.json({ limit: '4kb' }), async (req, res) => {
  const partstat = req.body && req.body.partstat
  if (!PARTSTATS.includes(partstat)) return res.status(400).json({ error: 'partstat must be ACCEPTED, TENTATIVE or DECLINED' })
  const { sendId, resend } = req.body
  if (sendId !== undefined && !isRequestId(sendId)) return res.status(400).json({ error: 'sendId must be 8 to 64 letters, digits or hyphens' })
  let ctx
  try {
    ctx = await begin(req, res, { needCalendar: false })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
  if (!ctx) return
  const { acct, inv, ics, parsed, calendar, dav } = ctx
  let stored = null
  let calendarError = ''
  if (dav) {
    try { stored = await findStored(acct, calendar, inv) } catch (err) { calendarError = davErrorResponse(err, acct, 'CalDAV').error }
  }
  let plan
  try {
    plan = planReply({ inv, ics, ownAddress: acct.email, partstat, stored, now: new Date() })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }
  if (needsConfirmation(req, res, ctx, stored)) return
  try {
    const messageData = {
      ...buildMessageData(acct, { to: plan.mail.to, subject: plan.mail.subject, body: plan.mail.text, inReplyTo: parsed.messageId, references: parsed.messageId ? [parsed.messageId] : undefined }),
      icalEvent: plan.mail.icalEvent
    }
    const digest = digestOf(acct, { to: messageData.to, subject: messageData.subject, body: messageData.text, inReplyTo: messageData.inReplyTo })
    await sendOnce({ id: sendId, digest, resend: resend === true, acct, from: messageData.from.address }, async (messageId) => {
      const date = new Date()
      const answer = { success: true, messageId }
      await createSmtpTransporter(acct).sendMail({ ...messageData, messageId, date })
      void accepted(acct, messageData, { messageId, date, answer })
      return answer
    })
  } catch (err) {
    if (err instanceof SendUnsure) return res.status(err.status).json({ error: err.message, code: err.code })
    console.error('[invitation] reply not sent:', err && err.message)
    return res.status(502).json({ error: `The reply could not be sent: ${err.message}` })
  }
  if (dav && !calendarError && plan.calendar) {
    try {
      await apply(acct, calendar, inv.uid, plan.calendar, stored)
      stored = plan.calendar.op === 'delete' ? null : await findStored(acct, calendar, inv)
    } catch (err) {
      calendarError = davErrorResponse(err, acct, 'CalDAV').error
    }
  }
  res.json({ success: true, sent: true, stored: describe(ctx, stored), ...(calendarError ? { calendarError } : {}) })
})

export default router
