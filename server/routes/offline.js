import { Router } from 'express'
import { offline } from '../lib/offline/index.js'
import { normalizeScope } from '../lib/offline/scope.js'
import { deliveries, onDeliveries } from '../lib/deliveries.js'
import { resolveAccount, state } from '../lib/state.js'

const router = Router()

const status = () => ({ ...offline.status(), deliveries: deliveries() })

router.get('/offline/status', (req, res) => {
  res.json(status())
})

router.get('/offline/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
  const send = () => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(status())}\n\n`) }
  send()
  const stops = [offline.subscribe(send), onDeliveries(send)]
  res.on('close', () => { for (const stop of stops) stop() })
})

router.post('/offline/sync', (req, res) => {
  const named = req.body && typeof req.body.email === 'string' ? req.body.email : ''
  const email = named || (req.get('x-account') ? (resolveAccount(req)?.email ?? '') : '')
  if (!email) return res.status(400).json({ error: 'email is required' })
  offline.syncNow(email)
  res.status(202).json({ started: true })
})

router.post('/offline/pause', async (req, res) => {
  const named = req.body && typeof req.body.email === 'string' ? req.body.email : ''
  const email = named || (req.get('x-account') ? (resolveAccount(req)?.email ?? '') : '')
  if (!email) return res.status(400).json({ error: 'email is required' })
  if (typeof req.body.paused !== 'boolean') return res.status(400).json({ error: 'paused must be true or false' })
  if (!(await offline.setPaused(email, req.body.paused))) return res.status(404).json({ error: 'account not found' })
  res.json({ paused: req.body.paused })
})

router.post('/offline/scope', async (req, res) => {
  const named = req.body && typeof req.body.email === 'string' ? req.body.email : ''
  const email = named || (req.get('x-account') ? (resolveAccount(req)?.email ?? '') : '')
  if (!email) return res.status(400).json({ error: 'email is required' })
  if (!normalizeScope(req.body)) return res.status(400).json({ error: 'scope must be all, 12m or 3m, and skip a list of folder names' })
  const saved = await offline.setScope(email, req.body)
  if (!saved) return res.status(404).json({ error: 'account not found' })
  res.json(saved)
})

router.post('/offline/dismiss-failed', async (req, res) => {
  const named = req.body && typeof req.body.email === 'string' ? req.body.email : ''
  const email = named || (req.get('x-account') ? (resolveAccount(req)?.email ?? '') : '')
  if (!email) return res.status(400).json({ error: 'email is required' })
  const acct = state.accounts.find((a) => String(a.email).toLowerCase() === email.toLowerCase())
  if (!acct) return res.status(404).json({ error: 'account not found' })
  res.json({ dismissed: await offline.dismissFailed(acct) })
})

export default router
