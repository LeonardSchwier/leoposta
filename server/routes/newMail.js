import { Router } from 'express'
import { getSetting, setSetting, state, isMailLocked } from '../lib/state.js'
import { createNewMailWatcher } from '../lib/newMail.js'
import { every, stop } from '../lib/timers.js'

const MAX_ACCOUNTS = 50
const MAX_FOLDERS = 100
const MAX_NAME = 500

const readStored = () => getSetting('newMail')
const current = (stored) => ({ enabled: stored?.enabled === true, folders: stored?.folders || {} })

function parseSettings(body) {
  const { enabled, folders } = body || {}
  if (typeof enabled !== 'boolean' || !folders || typeof folders !== 'object' || Array.isArray(folders)) return null
  const entries = Object.entries(folders)
  if (entries.length > MAX_ACCOUNTS) return null
  const name = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_NAME
  if (!entries.every(([email, list]) => name(email) && Array.isArray(list) && list.length <= MAX_FOLDERS && list.every(name))) return null
  return { enabled, folders: Object.fromEntries(entries) }
}

export function createNewMailRouter({
  watcher,
  read = readStored,
  write = (value) => setSetting('newMail', value),
  heartbeatMs = 25_000
} = {}) {
  const watch = watcher || createNewMailWatcher({
    accounts: () => state.accounts,
    settings: () => current(read()),
    isLocked: isMailLocked,
    intervalMs: Number(process.env.LEOPOSTA_NEW_MAIL_INTERVAL_MS) || 60_000
  })
  const router = Router()

  router.get('/new-mail/settings', (req, res) => res.json(current(read())))

  router.put('/new-mail/settings', (req, res) => {
    const settings = parseSettings(req.body)
    if (!settings) return res.status(400).json({ error: 'invalid notification settings' })
    write(settings)
    watch.settingsChanged()
    watch.check()
    res.json(settings)
  })

  router.post('/new-mail/check', (req, res) => {
    watch.check()
    res.status(202).json({ ok: true })
  })

  router.get('/new-mail/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' })
    const send = (chunk) => { if (!res.writableEnded && !res.destroyed) res.write(chunk) }
    const unsubscribe = watch.subscribe((event) => send(`event: new-mail\ndata: ${JSON.stringify(event)}\n\n`))
    const heartbeat = every(heartbeatMs, () => send(': keepalive\n\n'))
    res.on('close', () => { stop(heartbeat); unsubscribe() })
    send('event: ready\ndata: {}\n\n')
  })

  return router
}

export default createNewMailRouter()
