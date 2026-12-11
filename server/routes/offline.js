import { Router } from 'express'
import { offline } from '../lib/offline/index.js'

const router = Router()

router.get('/offline/status', (req, res) => {
  res.json(offline.status())
})

router.post('/offline/sync', (req, res) => {
  const email = req.body && typeof req.body.email === 'string' ? req.body.email : ''
  if (!email) return res.status(400).json({ error: 'email is required' })
  offline.syncNow(email)
  res.status(202).json({ started: true })
})

export default router
