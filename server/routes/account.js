import { Router } from 'express'
import { senderProblem } from '../lib/sender.js'
import rateLimit from 'express-rate-limit'
import {
  state, getAccount, getActiveAccount,
  addAccount, updateAccount, removeAccount, accountPayloadFrom, mergeAccount,
  getRememberedAccount, setRememberedAccount, isMailLocked
} from '../lib/state.js'
import { dropPool, verifyAccount } from '../lib/imap.js'
import { clearDavBaseCache } from '../lib/dav.js'
import { removeAccountKey } from '../lib/pgp.js'
import { removeAccountCertificates } from '../lib/smime/store.js'
import { offline } from '../lib/offline/index.js'

const router = Router()

const accountWriteLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  skip: (req) => !(req.body && req.body.verify === true),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'too_many_requests' }
})

function sanitize(acct) {
  const { imapPass, smtpPass, davPass, ...safe } = acct
  if (!safe.signature) safe.signature = { enabled: false, text: '', position: 'standard' }
  if (isMailLocked(acct)) {
    safe.passwordLocked = true
    if (offline.hasMailCopy(acct)) safe.cachedMail = true
  }
  return safe
}

async function removeKeys(acct) {
  await removeAccountKey(acct).catch(() => {})
  try { removeAccountCertificates(acct) } catch (err) { console.error('[smime] certificates of a removed account could not be deleted:', err && err.code) }
}

router.get('/accounts', (req, res) => {
  res.json(state.accounts.map(sanitize))
})

router.get('/active-account', (req, res) => {
  const acct = getAccount(getRememberedAccount())
  res.json({ email: acct ? acct.email : null })
})

router.put('/active-account', (req, res) => {
  const acct = getAccount(req.body && req.body.email)
  if (!acct) return res.status(404).json({ error: 'account not found' })
  setRememberedAccount(acct.email)
  res.json({ email: acct.email })
})

function badDavUrl(body) {
  const v = body && body.davUrl
  if (v === undefined || v === null || v === '') return null
  try {
    const u = new URL(String(v).trim())
    if (u.protocol === 'http:' || u.protocol === 'https:') return null
  } catch {}
  return 'CalDAV/CardDAV URL must start with https:// (or http://)'
}

const checkLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'too_many_requests' }
})

router.post('/accounts/:email/check', checkLimit, async (req, res) => {
  const acct = getAccount(req.params.email)
  if (!acct) return res.status(404).json({ error: 'account not found' })
  if (isMailLocked(acct)) return res.json({ ok: false, field: 'locked', error: 'the password is locked' })
  try {
    await verifyAccount(acct)
    res.json({ ok: true })
  } catch (err) {
    res.json({ ok: false, field: err.field || null, error: err.message })
  }
})

async function verifyOr400(res, candidate) {
  try {
    await verifyAccount(candidate)
    return true
  } catch (err) {
    res.status(400).json({ error: err.message, field: err.field || null, code: 'verify_failed' })
    return false
  }
}

router.post('/accounts', accountWriteLimit, async (req, res) => {
  try {
    const { email } = req.body || {}
    if (!email) return res.status(400).json({ error: 'email is required' })
    if (getAccount(email)) return res.status(409).json({ error: 'account already exists' })
    const davErr = badDavUrl(req.body)
    if (davErr) return res.status(400).json({ error: davErr, field: 'dav' })
    const senderErr = senderProblem(req.body)
    if (senderErr) return res.status(400).json({ error: senderErr })
    if (req.body.verify === true && !await verifyOr400(res, accountPayloadFrom(req.body))) return
    if (getAccount(email)) return res.status(409).json({ error: 'account already exists' })
    const acct = addAccount(req.body)
    dropPool(email)
    offline.accountSaved(email)
    res.json({ success: true, id: acct.id })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.put('/accounts/:email', accountWriteLimit, async (req, res) => {
  try {
    const existing = getAccount(req.params.email)
    if (!existing) return res.status(404).json({ error: 'account not found' })
    const body = req.body || {}
    const davErr = badDavUrl(body)
    if (davErr) return res.status(400).json({ error: davErr, field: 'dav' })
    const senderErr = senderProblem(body)
    if (senderErr) return res.status(400).json({ error: senderErr })
    if (body.verify === true && !await verifyOr400(res, mergeAccount(existing, body))) return
    const merged = updateAccount(req.params.email, body)
    dropPool(req.params.email)
    clearDavBaseCache()
    offline.accountSaved(merged.email || req.params.email)
    res.json({ success: true, id: merged.id })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/accounts/:email', async (req, res) => {
  const acct = getAccount(req.params.email)
  const removed = removeAccount(req.params.email)
  dropPool(req.params.email)
  clearDavBaseCache()
  if (!removed) return res.status(404).json({ error: 'account not found' })
  await offline.removeCopy(acct).catch(() => {})
  await removeKeys(acct)
  res.json({ success: true })
})

router.get('/account', (req, res) => {
  const acct = getActiveAccount()
  if (!acct) return res.json({ connected: false })
  res.json(sanitize(acct))
})

router.post('/account', (req, res) => {
  try {
    const { email } = req.body || {}
    if (email && getAccount(email)) {
      const merged = updateAccount(email, req.body)
      dropPool(email)
      return res.json({ success: true, id: merged.id })
    }
    if (!email) return res.status(400).json({ error: 'email is required' })
    const acct = addAccount(req.body)
    dropPool(email)
    res.json({ success: true, id: acct.id })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/account', async (req, res) => {
  const first = getActiveAccount()
  if (!first) return res.status(404).json({ error: 'no account' })
  removeAccount(first.email)
  dropPool(first.email)
  await offline.removeCopy(first).catch(() => {})
  await removeKeys(first)
  res.json({ success: true })
})

export default router
