import { Router } from 'express'
import { resolveAccount } from '../lib/state.js'
import { ownKey, PgpKeyError } from '../lib/pgp.js'
import { uploadPublicKey, requestVerification, wkdEntries, wkdKeyFile } from '../lib/keyPublish.js'
import { createRecovery, restoreRecovery } from '../lib/keyRecovery.js'
import { unlockLimiter } from './pgp.js'

const router = Router()

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (err) {
    if (err instanceof PgpKeyError) return res.status(err.status).json({ error: err.message })
    console.error('[pgp] request failed:', err && err.name)
    res.status(500).json({ error: 'The key operation failed' })
  }
}

const keyOf = (req) => ownKey(resolveAccount(req), req.params.fingerprint)

function confirmed(req) {
  if (req.body?.confirm !== true) throw new PgpKeyError('Publishing needs a confirmation')
}

router.post('/pgp/keys/:fingerprint/publish', handle(async (req, res) => {
  confirmed(req)
  res.json(await uploadPublicKey(await keyOf(req)))
}))

router.post('/pgp/keys/:fingerprint/publish/verify', handle(async (req, res) => {
  confirmed(req)
  res.json(await requestVerification(await keyOf(req), req.body))
}))

router.get('/pgp/keys/:fingerprint/wkd', handle(async (req, res) => {
  res.json({ entries: wkdEntries(await keyOf(req)) })
}))

router.get('/pgp/keys/:fingerprint/wkd/key', handle(async (req, res) => {
  const { name, data } = await wkdKeyFile(await keyOf(req), String(req.query.address || ''))
  res.type('application/octet-stream').set('Cache-Control', 'no-store').attachment(name).send(data)
}))

router.post('/pgp/keys/:fingerprint/recovery', handle(async (req, res) => {
  const gate = unlockLimiter.attempt()
  if (!gate.ok) {
    res.set('Retry-After', String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))))
    throw new PgpKeyError('Too many wrong passphrases. Wait a minute and try again.', 429)
  }
  const made = await createRecovery(resolveAccount(req), req.params.fingerprint, req.body?.passphrase)
  unlockLimiter.reset()
  res.set('Cache-Control', 'no-store').json(made)
}))

router.post('/pgp/restore', handle(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await restoreRecovery(resolveAccount(req), req.body || {}))
}))

export default router
