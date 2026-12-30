import { Router } from 'express'
import { resolveAccount } from '../lib/state.js'
import { createAttemptLimiter } from '../lib/throttle.js'
import { checkNewPassphrase } from '../lib/pgp.js'
import { SmimeError } from '../lib/smime/errors.js'
import { recipientCertificates } from '../lib/smime/send.js'
import {
  addAuthority, addRevocationList, importOwn, listAuthorities, listPeople, listRevocations, lockOwn, ownCertificates,
  removeAuthority, removeOwn, removePerson, removeRevocationList, smimeState, unlockOwn
} from '../lib/smime/store.js'

const router = Router()
const MAX_FILE_CHARS = 350_000
const MAX_PASSWORD = 1024
const FINGERPRINT = /^[0-9A-F]{64}$/

export const unlockLimiter = createAttemptLimiter({ max: 5, windowMs: 60_000 })

function fail(res, err) {
  if (err instanceof SmimeError || err.status === 400) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
  console.error('[smime] request failed:', err.code || err.name)
  return res.status(500).json({ error: 'The S/MIME operation failed' })
}

function fileOf(body) {
  const text = body?.file
  if (typeof text !== 'string' || !text || text.length > MAX_FILE_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null
  return new Uint8Array(Buffer.from(text, 'base64'))
}

router.get('/smime/status', (req, res) => res.json(smimeState(resolveAccount(req))))

router.post('/smime/import', async (req, res) => {
  try {
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    const file = fileOf(req.body)
    const { password, passphrase } = req.body || {}
    if (!file) return res.status(400).json({ error: 'file must be a PKCS#12 file in base64, at most 256 KB' })
    if (typeof password !== 'string' || password.length > MAX_PASSWORD) return res.status(400).json({ error: 'password must be text' })
    checkNewPassphrase(passphrase)
    res.json({ success: true, state: await importOwn(acct, { file, password, passphrase }) })
  } catch (err) {
    fail(res, err)
  }
})

router.post('/smime/unlock', async (req, res) => {
  const acct = resolveAccount(req)
  if (!ownCertificates(acct).length) return res.status(404).json({ error: 'smime_no_certificate' })
  const gate = unlockLimiter.attempt()
  if (!gate.ok) {
    res.set('Retry-After', String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))))
    return res.status(429).json({ error: 'too_many_attempts' })
  }
  try {
    await unlockOwn(acct, req.body?.passphrase)
    unlockLimiter.reset()
    res.json({ ok: true })
  } catch (err) {
    fail(res, err)
  }
})

router.post('/smime/lock', (req, res) => { lockOwn(resolveAccount(req)); res.json({ ok: true }) })

router.delete('/smime/certificates/:fingerprint', (req, res) => {
  const acct = resolveAccount(req)
  if (!FINGERPRINT.test(req.params.fingerprint) || !removeOwn(acct, req.params.fingerprint)) return res.status(404).json({ error: 'certificate_not_found' })
  res.json({ success: true, state: smimeState(acct) })
})

router.post('/smime/lookup', async (req, res) => {
  const list = req.body?.recipients
  if (!Array.isArray(list) || list.length > 500) return res.status(400).json({ error: 'recipients must be a list' })
  try {
    const { found, missing } = await recipientCertificates(list.map(String), resolveAccount(req))
    res.json({ found, missing })
  } catch (err) {
    fail(res, err)
  }
})

router.get('/smime/recipients', (req, res) => res.json({ recipients: listPeople() }))

router.delete('/smime/recipients/:address/:fingerprint', (req, res) => {
  if (!removePerson(req.params.address, req.params.fingerprint)) return res.status(404).json({ error: 'certificate_not_found' })
  res.json({ success: true })
})

router.get('/smime/authorities', (req, res) => res.json({ authorities: listAuthorities() }))

router.post('/smime/authorities', async (req, res) => {
  const file = fileOf(req.body)
  if (!file) return res.status(400).json({ error: 'file must be a certificate in base64, at most 256 KB' })
  try {
    res.json(await addAuthority(file, req.body.confirm))
  } catch (err) {
    fail(res, err)
  }
})

router.delete('/smime/authorities/:fingerprint', (req, res) => {
  if (!removeAuthority(req.params.fingerprint)) return res.status(404).json({ error: 'certificate_not_found' })
  res.json({ success: true })
})

router.get('/smime/revocations', (req, res) => res.json({ revocations: listRevocations() }))

router.post('/smime/revocations', async (req, res) => {
  try {
    const file = fileOf(req.body)
    const issuer = req.body?.issuer === undefined ? undefined : fileOf({ file: req.body.issuer })
    if (!file || issuer === null) throw new SmimeError('smime_bad_crl')
    res.json({ revocation: await addRevocationList(file, issuer) })
  } catch (err) {
    fail(res, err)
  }
})

router.delete('/smime/revocations/:fingerprint', (req, res) => {
  if (!FINGERPRINT.test(req.params.fingerprint) || !removeRevocationList(req.params.fingerprint)) return res.status(404).json({ error: 'revocation_list_not_found' })
  res.json({ success: true })
})

export default router
