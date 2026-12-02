/**
 * Opening an encrypted attachment (.asc/.gpg/.pgp): the server decrypts it
 * with the key of the message's account (GET …/attachment/:id/decrypted) and
 * answers 423 while that key is locked, 409 without a key, 422 when the file
 * is not for this key. Each answer becomes a result the preview can show; this
 * never throws.
 */
import { decryptedFilename } from './attachments'

type Failure = { ok: false, reason: 'locked' | 'no_key' | 'failed' | 'gone' | 'error', message: string }

export type DecryptedAttachment =
  | { ok: true, blob: Blob, filename: string, contentType: string }
  | Failure

/** One attachment of the MIME message an encrypted file holds. */
export interface DecryptedPart { id: string, filename: string, contentType: string, size: number }

/** What GET …/decrypted/info tells about a decrypted file. `verified`: true
 * (good signature), false (bad), null (signer's key unknown, or not signed). */
export interface DecryptedInfo {
  filename: string
  contentType: string
  size: number
  signed: boolean
  verified: boolean | null
  signer: string | null
  parts: DecryptedPart[]
}

function unreachable(e: unknown): Failure {
  return { ok: false, reason: 'error', message: `Could not reach the server to decrypt this file: ${e instanceof Error ? e.message : String(e)}` }
}

function failure(status: number): Failure {
  if (status === 423) return { ok: false, reason: 'locked', message: 'Your private key is locked. Enter its passphrase to open this file.' }
  if (status === 409) return { ok: false, reason: 'no_key', message: 'No OpenPGP private key is set up for this account. Add its private key in Settings → PGP to open this file.' }
  if (status === 422) return { ok: false, reason: 'failed', message: 'This file is not encrypted to your key, or it is damaged.' }
  if (status === 404) return { ok: false, reason: 'gone', message: 'This attachment is no longer on the server.' }
  return { ok: false, reason: 'error', message: `The file could not be decrypted (HTTP ${status}).` }
}

/** The decrypted bytes (GET …/decrypted, or one inner part with ?part=). */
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
  if (!res.ok) return failure(res.status)
  const contentType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase()
  return { ok: true, blob: await res.blob(), filename: decryptedFilename(filename, contentType), contentType }
}

/** The description of the decrypted file (GET …/decrypted/info). */
export async function fetchDecryptedInfo(fetchInfo: () => Promise<Response>): Promise<{ ok: true, info: DecryptedInfo } | Failure> {
  let res: Response
  try {
    res = await fetchInfo()
  } catch (e) {
    return unreachable(e)
  }
  if (!res.ok) return failure(res.status)
  try {
    return { ok: true, info: await res.json() as DecryptedInfo }
  } catch (e) {
    return unreachable(e)
  }
}
