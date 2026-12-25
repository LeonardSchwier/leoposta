import { decryptedFilename } from './attachments'

type Failure = { ok: false, reason: 'locked' | 'no_key' | 'gnupg' | 'failed' | 'gone' | 'error', message: string, keyIds?: string[] }

export type DecryptedAttachment =
  | { ok: true, blob: Blob, filename: string, contentType: string }
  | Failure

export interface DecryptedPart { id: string, filename: string, contentType: string, size: number }

export interface DecryptedInfo {
  filename: string
  contentType: string
  size: number
  signed: boolean
  verified: boolean | null
  signer: string | null
  signerAddresses?: string[]
  parts: DecryptedPart[]
}

function unreachable(e: unknown): Failure {
  return { ok: false, reason: 'error', message: `Could not reach the server to decrypt this file: ${e instanceof Error ? e.message : String(e)}` }
}

async function errorBody(res: Response): Promise<{ error?: string, keyIds?: string[] }> {
  try {
    const d = await res.json()
    return d && typeof d === 'object' ? { error: typeof d.error === 'string' ? d.error : undefined, keyIds: Array.isArray(d.keyIds) ? d.keyIds.filter((k: unknown) => typeof k === 'string') : undefined } : {}
  } catch { return {} }
}

async function failureOf(res: Response): Promise<Failure> {
  const { error, keyIds } = await errorBody(res)
  const ids = keyIds?.length ? ` (key ID ${keyIds.join(', ')})` : ''
  if (error === 'pgp_gnupg_available') return { ok: false, reason: 'gnupg', message: `This file is encrypted to your key${ids} in GnuPG on this computer.`, keyIds }
  if (error === 'pgp_wrong_key') return { ok: false, reason: 'failed', message: `This file is encrypted to a key that is not set up in Leoposta${ids}. Add it in Settings → PGP.`, keyIds }
  if (error === 'gpg_failed') return { ok: false, reason: 'failed', message: 'GnuPG could not decrypt this file (its passphrase window was closed, or the key cannot be used).' }
  return failure(res.status)
}

function failure(status: number): Failure {
  if (status === 423) return { ok: false, reason: 'locked', message: 'Your private key is locked. Enter its passphrase to open this file.' }
  if (status === 409) return { ok: false, reason: 'no_key', message: 'No OpenPGP private key is set up for this account. Add its private key in Settings → PGP to open this file.' }
  if (status === 422) return { ok: false, reason: 'failed', message: 'This file is not encrypted to your key, or it is damaged.' }
  if (status === 404) return { ok: false, reason: 'gone', message: 'This attachment is no longer on the server.' }
  return { ok: false, reason: 'error', message: `The file could not be decrypted (HTTP ${status}).` }
}

export async function fetchDecryptedAttachment(
  fetchDecrypted: () => Promise<Response>,
  filename: string
): Promise<DecryptedAttachment> {
  let res: Response
  try {
    res = await fetchDecrypted()
  } catch (e) {
    return unreachable(e)
  }
  if (!res.ok) return failureOf(res)
  const contentType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase()
  return { ok: true, blob: await res.blob(), filename: decryptedFilename(filename, contentType), contentType }
}

export async function fetchDecryptedInfo(fetchInfo: () => Promise<Response>): Promise<{ ok: true, info: DecryptedInfo } | Failure> {
  let res: Response
  try {
    res = await fetchInfo()
  } catch (e) {
    return unreachable(e)
  }
  if (!res.ok) return failureOf(res)
  try {
    return { ok: true, info: await res.json() as DecryptedInfo }
  } catch (e) {
    return unreachable(e)
  }
}
