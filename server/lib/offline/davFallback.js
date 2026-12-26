import { davErrorResponse } from '../dav.js'
import { offline } from './index.js'

export async function davFromCopy(res, err, acct, answer) {
  if (davErrorResponse(err, acct).code !== 'dav_unreachable') return false
  const out = await offline.withCopy(acct, answer).catch(() => undefined)
  if (!out) return false
  if (out.conflict) res.status(409).json({ error: out.conflict })
  else res.json(out)
  return true
}
