import express from 'express'
import cors from 'cors'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { every } from './lib/timers.js'

import { requireToken, openSession } from './lib/auth.js'
import { signInLink } from './lib/token.js'
import { apiRateLimit } from './lib/apiRateLimit.js'
import { requireAllowedHost } from './lib/hostcheck.js'
import { appCsp } from './lib/csp.js'
import { apiErrorHandler, originNotAllowedError } from './lib/errors.js'
import { API_TOKEN, TOKEN_FROM_ENV, ALLOWED_ORIGINS, state, damagedFiles, lockedPasswords } from './lib/state.js'

import accountRoutes from './routes/account.js'
import mailRoutes from './routes/mail.js'
import rulesRoutes from './routes/rules.js'
import preferencesRoutes from './routes/preferences.js'
import calendarRoutes from './routes/calendar.js'
import taskRoutes from './routes/tasks.js'
import invitationRoutes from './routes/invitation.js'
import defaultsRoutes from './routes/defaults.js'
import carddavRoutes from './routes/carddav.js'
import pgpRoutes from './routes/pgp.js'
import pgpPublishRoutes from './routes/pgpPublish.js'
import smimeRoutes from './routes/smime.js'
import sendRoutes, { processScheduledMessages, recoverDeliveries } from './routes/send.js'
import idleRoutes from './routes/idle.js'
import newMailRoutes from './routes/newMail.js'
import goaRoutes from './routes/goa.js'
import versionRoutes from './routes/version.js'
import offlineRoutes from './routes/offline.js'
import grammarRoutes from './routes/grammar.js'
import snoozeRoutes, { snoozer } from './routes/snooze.js'
import autoconfigRoutes from './routes/autoconfig.js'
import subscriptionRoutes from './routes/subscriptions.js'
import { offline } from './lib/offline/index.js'

import { processPgp } from './lib/pgp.js'

const app = express()

app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' })
  next()
})

app.use(requireAllowedHost({ allowedOrigins: ALLOWED_ORIGINS, allowedHostsEnv: process.env.ALLOWED_HOSTS }))

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true)
    cb(originNotAllowedError(), false)
  }
}))

app.get('/api/health', (req, res) => res.json({ ok: true }))
app.use('/api', apiRateLimit(API_TOKEN))
app.use('/api', requireToken(API_TOKEN))
app.get('/api/session', (req, res) => res.json({ ok: true }))
app.post('/api/session', openSession(API_TOKEN))

app.get('/api/status', (req, res) => {
  const accounts = state.accounts || []
  res.json({
    connected: accounts.length > 0,
    account: accounts.length > 0 ? accounts[0].email : null,
    accounts: accounts.map(a => a.email),
    damagedFiles,
    lockedPasswords: lockedPasswords(),
    version: '0.1.0'
  })
})

const defaultJson = express.json({ limit: '1mb' })
const OWN_JSON_PARSER = new Set(['/api/send', '/api/drafts', '/api/calendar/import', '/api/contacts/import'])
app.use((req, res, next) => (OWN_JSON_PARSER.has(req.path) ? next() : defaultJson(req, res, next)))

app.use('/api', accountRoutes)
app.use('/api', mailRoutes)
app.use('/api', rulesRoutes)
app.use('/api', preferencesRoutes)
app.use('/api', calendarRoutes)
app.use('/api', taskRoutes)
app.use('/api', invitationRoutes)
app.use('/api', defaultsRoutes)
app.use('/api', carddavRoutes)
app.use('/api', pgpRoutes)
app.use('/api', pgpPublishRoutes)
app.use('/api', smimeRoutes)
app.use('/api', sendRoutes)
app.use('/api', idleRoutes)
app.use('/api', newMailRoutes)
app.use('/api', goaRoutes)
app.use('/api', versionRoutes)
app.use('/api', offlineRoutes)
app.use('/api', grammarRoutes)
app.use('/api', snoozeRoutes)
app.use('/api', autoconfigRoutes)
app.use('/api', subscriptionRoutes)

const DIST_DIR = process.env.LEOPOSTA_DIST_DIR
  ? path.resolve(process.env.LEOPOSTA_DIST_DIR)
  : path.resolve(new URL('..', import.meta.url).pathname, 'dist')
if (fs.existsSync(DIST_DIR)) {
  app.use(appCsp)
  app.use(express.static(DIST_DIR, { maxAge: '1h' }))
  app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(DIST_DIR, 'index.html')))
  console.log(`Serving PWA from ${DIST_DIR}`)
}

app.use(apiErrorHandler)

export { processPgp }
export { processScheduledMessages }

export function createApp() {
  return app
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  every(30000, processScheduledMessages)
  void recoverDeliveries()
  const wakeDue = () => { snoozer.tick().catch((err) => console.error('[snooze] tick failed:', err?.message)) }
  every(Number(process.env.LEOPOSTA_SNOOZE_INTERVAL_MS) || 30000, wakeDue)
  wakeDue()
  if (process.env.LEOPOSTA_OFFLINE !== '0') offline.start()

  const PORT = parseInt(process.env.PORT || '3001', 10)
  const HOST = process.env.HOST || '127.0.0.1'
  app.listen(PORT, HOST, () => {
    if (!TOKEN_FROM_ENV) console.log(`Sign in once per browser: ${signInLink(API_TOKEN, ALLOWED_ORIGINS[0])}`)
    console.log(`Mail server running on http://${HOST}:${PORT}`)
    console.log(`Accounts: ${state.accounts.length ? state.accounts.map(a => a.email).join(', ') : 'not configured'}`)
    console.log(`Scheduled messages: ${state.scheduledMessages.length}`)
  })
}
