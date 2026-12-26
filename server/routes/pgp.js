import { Router } from 'express'
import { resolveAccount } from '../lib/state.js'
import { createAttemptLimiter } from '../lib/throttle.js'
import {
  pgpState, savePgp, deletePgp, deleteOwnKey, setDefaultOwnKey, unlockFromPassphrase, pgpLock, hasOwnKey,
  listPublicKeys, deletePublicKeys, generatePgp, exportOwnKey
} from '../lib/pgp.js'
import { lookupRecipientKeys } from '../lib/pgpSend.js'
import { secretKeys, gnupgEnabledByEnv } from '../lib/gnupg.js'
import { getSetting, setSetting } from '../lib/state.js'
import { findKeyOnline } from '../lib/keyLookup.js'

const router = Router()

export const unlockLimiter = createAttemptLimiter({ max: 5, windowMs: 60_000 })

router.get('/pgp/status', async (req, res) => res.json(await pgpState(resolveAccount(req))))

router.post('/pgp/unlock', async (req, res) => {
  const acct = resolveAccount(req)
  if (!hasOwnKey(acct)) return res.status(404).json({ error: 'no_private_key' })
  const gate = unlockLimiter.attempt()
  if (!gate.ok) {
    res.set('Retry-After', String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))))
    return res.status(429).json({ error: 'too_many_attempts' })
  }
  try {
    await unlockFromPassphrase(acct, req.body && req.body.passphrase)
    unlockLimiter.reset()
    res.json({ ok: true })
  } catch {
    res.status(401).json({ error: 'bad_passphrase' })
  }
})

router.post('/pgp/lock', async (req, res) => { await pgpLock(resolveAccount(req)); res.json({ ok: true }) })

router.put('/pgp', async (req, res) => {
  try {
    const { privateAsc, publicAsc, passphrase } = req.body || {}
    if (!privateAsc && !publicAsc && passphrase === undefined) {
      return res.status(400).json({ error: 'Nothing to save' })
    }
    res.json({ success: true, state: await savePgp(resolveAccount(req), { privateAsc, publicAsc, passphrase }) })
  } catch (err) {
    res.status(400).json({ error: err.message })
  }
})

router.post('/pgp/generate', async (req, res) => {
  try {
    res.json({ success: true, state: await generatePgp(resolveAccount(req), req.body && req.body.passphrase) })
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.get('/pgp/keys/:fingerprint/export', async (req, res) => {
  try {
    const part = req.query.part === 'private' ? 'private' : 'public'
    const armored = await exportOwnKey(resolveAccount(req), req.params.fingerprint, part)
    res.type('application/pgp-keys').set('Cache-Control', 'no-store').attachment(`${part}-key.asc`).send(armored)
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.delete('/pgp', async (req, res) => res.json({ success: true, state: await deletePgp(resolveAccount(req)) }))

router.delete('/pgp/keys/:fingerprint', async (req, res) => {
  const acct = resolveAccount(req)
  if (!(await deleteOwnKey(acct, req.params.fingerprint).catch(() => false))) return res.status(404).json({ error: 'key_not_found' })
  res.json({ success: true, state: await pgpState(acct) })
})

router.put('/pgp/keys/:fingerprint/default', async (req, res) => {
  const acct = resolveAccount(req)
  if (!(await setDefaultOwnKey(acct, req.params.fingerprint).catch(() => false))) return res.status(404).json({ error: 'key_not_found' })
  res.json({ success: true, state: await pgpState(acct) })
})

router.get('/pgp/gnupg', async (req, res) => {
  const keys = await secretKeys().catch(() => [])
  res.json({
    available: gnupgEnabledByEnv() && keys.length > 0,
    enabled: getSetting('useGnupg'),
    keys: keys.map((k) => ({ fingerprint: k.fingerprint, userIds: k.userIds }))
  })
})

router.put('/pgp/gnupg', (req, res) => {
  const enabled = req.body && req.body.enabled
  if (enabled !== true && enabled !== false) return res.status(400).json({ error: 'enabled must be true or false' })
  setSetting('useGnupg', enabled)
  res.json({ success: true, enabled })
})

router.get('/pgp/publics', async (req, res) => res.json({ keys: await listPublicKeys() }))

router.delete('/pgp/publics', async (req, res) => { await deletePublicKeys(); res.json({ success: true }) })

router.delete('/pgp/publics/:fingerprint', async (req, res) => {
  if (!/^[0-9A-Fa-f]{16,64}$/.test(req.params.fingerprint)) return res.status(400).json({ error: 'invalid fingerprint' })
  if (!await deletePublicKeys(req.params.fingerprint)) return res.status(404).json({ error: 'key not found' })
  res.json({ success: true })
})

router.post('/pgp/lookup', async (req, res) => {
  const list = req.body && req.body.recipients
  if (!Array.isArray(list) || list.length > 500) return res.status(400).json({ error: 'recipients must be a list' })
  const { found, missing } = await lookupRecipientKeys(list.map(String))
  res.json({ found, missing })
})

router.post('/pgp/find', async (req, res) => {
  if (getSetting('keyLookup') !== true) return res.status(409).json({ error: 'Online key search is switched off in Preferences' })
  const list = req.body && req.body.recipients
  if (!Array.isArray(list) || !list.length || list.length > 20 || !list.every((a) => typeof a === 'string' && a.length <= 254)) {
    return res.status(400).json({ error: 'recipients must be a list of 1 to 20 addresses' })
  }
  try {
    const results = []
    const until = Date.now() + 60_000
    for (const address of list) {
      if (Date.now() > until) { results.push({ address, found: false, unreachable: true }); continue }
      const { key, source, unreachable } = await findKeyOnline(address)
      if (key) await savePgp(null, { publicAsc: key.armor() })
      results.push({ address, found: !!key, unreachable, ...(key ? { source, fingerprint: key.getFingerprint().toUpperCase() } : {}) })
    }
    res.json({ results })
  } catch (err) {
    console.error('[pgp] key lookup failed:', err && err.message)
    res.status(500).json({ error: 'The key search failed' })
  }
})

export default router
