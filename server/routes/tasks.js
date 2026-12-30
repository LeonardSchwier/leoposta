import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { resolveAccount, invalidateAccountDavCache } from '../lib/state.js'
import {
  davRequest, resolveDavBase, extractDataBlocks, joinDavPath, hrefPath, hrefKey, isDavConfigured, davErrorResponse, DavNotConfiguredError, decodeXmlText
} from '../lib/dav.js'
import { listTaskLists } from '../lib/davCollections.js'
import { parseTodo, readTasks, MAX_TASK_ICS, taskListBody } from '../lib/todos.js'
import { davFromCopy } from '../lib/offline/davFallback.js'
import { copyTaskLists, copyTasks } from '../lib/offline/read.js'
import { queueSave, queueRemove, CHANGED } from '../lib/offline/davQueue.js'
import { targetHrefs, atUidName } from '../lib/davNames.js'

const router = Router()
const MAX_NAME = 200

const TASKS_REPORT = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VTODO"/></c:comp-filter></c:filter>
</c:calendar-query>`

function davAccount(req) {
  const acct = resolveAccount(req)
  return acct && isDavConfigured(acct) ? acct : null
}

function fail(res, err, acct, what) {
  const r = davErrorResponse(err, acct, 'CalDAV')
  if (r.status >= 500) console.error(`CalDAV ${what} error:`, err && err.message)
  if (res.req.query.background === '1') return res.json({ failed: true })
  res.status(r.status).json({ error: r.error, code: r.code })
}

function plainSegment(segment) {
  let decoded
  try { decoded = decodeURIComponent(segment) } catch { return false }
  return decoded !== '.' && decoded !== '..' && !/[/\\\p{Cc}]/u.test(decoded)
}

const isList = (list) => typeof list === 'string' && list.startsWith('/') && list.split('/').every(plainSegment)

function itemPath(list, uid, href) {
  const base = joinDavPath('', list)
  if (!href) return `${base}/${encodeURIComponent(uid)}.ics`
  if (typeof href !== 'string' || !href.startsWith('/')) return null
  return hrefKey(href).startsWith(`${hrefKey(base)}/`) && href.split('/').every(plainSegment) ? href : null
}

const itemPaths = (list, uid, href, path) => targetHrefs(joinDavPath('', list), uid, '.ics', href ? path : undefined)

const cleanEtag = (etag) => (typeof etag === 'string' ? decodeXmlText(etag).replace(/^W\//, '').replace(/["\r\n]/g, '') : '')

router.get('/tasks/lists', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return res.json({ configured: false, lists: [] })
  try {
    const lists = await listTaskLists(acct)
    res.json({ configured: true, lists: lists.map((l) => ({ href: l.href, name: l.displayname })) })
  } catch (err) {
    if (await davFromCopy(res, err, acct, copyTaskLists)) return
    fail(res, err, acct, 'task lists')
  }
})

router.post('/tasks/lists', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'new task list')
  const name = typeof req.body?.name === 'string' ? req.body.name.replace(/\p{Cc}/gu, ' ').trim().slice(0, MAX_NAME) : ''
  if (!name) return res.status(400).json({ error: 'name required' })
  try {
    const basePath = (await resolveDavBase(acct, 'calendar')).basePath
    const href = `${joinDavPath(basePath, randomUUID())}/`
    await davRequest('MKCALENDAR', href, taskListBody(name), null, acct)
    res.json({ success: true, list: { href, name } })
  } catch (err) {
    fail(res, err, acct, 'new task list')
  }
})

router.get('/tasks', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'tasks')
  const { list } = req.query
  if (!isList(list)) return res.status(400).json({ error: 'list param required' })
  try {
    const r = await davRequest('REPORT', `${joinDavPath('', list)}/`, TASKS_REPORT, null, acct, 1)
    res.json(readTasks(extractDataBlocks(r.body, 'calendar-data').map((b) => ({ href: hrefPath(b.href), etag: b.etag, ics: decodeXmlText(b.body) }))))
  } catch (err) {
    if (await davFromCopy(res, err, acct, (store) => copyTasks(store, { list }))) return
    fail(res, err, acct, 'tasks')
  }
})

router.put('/tasks/item', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'task PUT')
  const { list, ics, uid, href } = req.body || {}
  const create = req.body?.create === true
  if (!isList(list) || typeof uid !== 'string' || !uid || typeof ics !== 'string' || ics.length > MAX_TASK_ICS) return res.status(400).json({ error: 'list, uid and ics required' })
  if (!parseTodo(ics)) return res.status(400).json({ error: 'ics has no VTODO' })
  const path = itemPath(list, uid, href)
  if (!path) return res.status(400).json({ error: 'href is not in this list' })
  const etag = cleanEtag(req.body.etag)
  try {
    const condition = create ? { 'If-None-Match': '*' } : { 'If-Match': `"${etag}"` }
    const r = await atUidName(itemPaths(list, uid, href, path), (target) => davRequest('PUT', target, ics, 'text/calendar; charset=utf-8', acct, undefined, condition))
    invalidateAccountDavCache(acct.id)
    res.json({ success: true, uid, etag: cleanEtag(r.headers.etag || '') })
  } catch (err) {
    if (err.davStatus === 412) return res.status(409).json({ error: create ? 'This task already exists.' : CHANGED })
    if (await davFromCopy(res, err, acct, (store) => queueSave(store, { kind: 'task', collection: list, uid, href: path, data: ics, create, seen: etag }))) return
    fail(res, err, acct, 'task PUT')
  }
})

router.delete('/tasks/item', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'task DELETE')
  const { list, uid, href } = req.query
  if (!isList(list) || typeof href !== 'string' || !href) return res.status(400).json({ error: 'list and href required' })
  const path = itemPath(list, uid, href)
  if (!path) return res.status(400).json({ error: 'href is not in this list' })
  const etag = cleanEtag(req.query.etag)
  const parent = typeof req.query.parent === 'string' ? req.query.parent : ''
  try {
    await atUidName(itemPaths(list, uid, href, path), (target) => davRequest('DELETE', target, null, null, acct, undefined, { 'If-Match': `"${etag}"` }))
    invalidateAccountDavCache(acct.id)
    res.json({ success: true })
  } catch (err) {
    if (err.davStatus === 404) return res.json({ success: true })
    if (err.davStatus === 412) return res.status(409).json({ error: CHANGED })
    if (await davFromCopy(res, err, acct, (store) => queueRemove(store, { kind: 'task', collection: list, uid, href: path, seen: etag, parent }))) return
    fail(res, err, acct, 'task DELETE')
  }
})

export default router
