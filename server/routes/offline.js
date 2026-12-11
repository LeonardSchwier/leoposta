import { Router } from 'express'
import { offline } from '../lib/offline/index.js'
import { resolveAccount } from '../lib/state.js'

const router = Router()

router.get('/offline/status', (req, res) => {
  res.json(offline.status())
})

router.post('/offline/sync', (req, res) => {
  const named = req.body && typeof req.body.email === 'string' ? req.body.email : ''
  const email = named || (req.get('x-account') ? (resolveAccount(req)?.email ?? '') : '')
  if (!email) return res.status(400).json({ error: 'email is required' })
  offline.syncNow(email)
  res.status(202).json({ started: true })
})

export default router
