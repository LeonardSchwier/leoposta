// Encrypted attachments (docs/design/pgp-encrypted-attachments.md): the
// decrypted file's name, the route path, and what each server answer means.
import { describe, it, expect } from 'vitest'
import { decryptedFilename } from '../lib/attachments'
import { decryptedAttachmentPath } from '../lib/attachmentDownload'
import { fetchDecryptedAttachment, fetchDecryptedInfo } from '../lib/encryptedAttachment'

describe('decryptedFilename', () => {
  it('drops .asc/.gpg/.pgp and keeps an extension that is left', () => {
    expect(decryptedFilename('Report.PDF.gpg', 'application/pdf')).toBe('Report.PDF')
    expect(decryptedFilename('notes.txt.asc', 'text/plain')).toBe('notes.txt')
  })
  it('adds the extension of the decrypted type when none is left', () => {
    expect(decryptedFilename('encrypted.asc', 'text/plain; charset=utf-8')).toBe('encrypted.txt')
    expect(decryptedFilename('scan.pgp', 'image/png')).toBe('scan.png')
    expect(decryptedFilename('doc.gpg', 'application/pdf')).toBe('doc.pdf')
    expect(decryptedFilename('photo.asc', 'image/jpeg')).toBe('photo.jpg')
  })
  it('keeps a name without extension for an unknown type, and names an empty one', () => {
    expect(decryptedFilename('blob.gpg', 'application/octet-stream')).toBe('blob')
    expect(decryptedFilename('.asc', 'text/plain')).toBe('decrypted.txt')
    expect(decryptedFilename('', '')).toBe('decrypted')
  })
})

describe('decryptedAttachmentPath', () => {
  it('is the download path plus /decrypted, with every part encoded', () => {
    expect(decryptedAttachmentPath('7', 'pgp-0', 'Archiv/2026 ü')).toBe(
      '/api/message/7/attachment/pgp-0/decrypted?folder=Archiv%2F2026%20%C3%BC'
    )
  })
  it('names /decrypted/info, or one inner part', () => {
    expect(decryptedAttachmentPath('7', '1', 'INBOX', { info: true })).toBe('/api/message/7/attachment/1/decrypted/info?folder=INBOX')
    expect(decryptedAttachmentPath('7', '1', 'INBOX', { part: '0' })).toBe('/api/message/7/attachment/1/decrypted?folder=INBOX&part=0')
  })
})

describe('fetchDecryptedInfo', () => {
  it('200: the info as sent', async () => {
    const info = { filename: 'encrypted.txt', contentType: 'text/plain', size: 5, signed: true, verified: true, signer: 'abcd', parts: [{ id: '0', filename: 'plan.bin', contentType: 'application/octet-stream', size: 3 }] }
    expect(await fetchDecryptedInfo(answer(200, JSON.stringify(info), 'application/json'))).toEqual({ ok: true, info })
  })
  it('maps the errors like the bytes route', async () => {
    expect(await fetchDecryptedInfo(json(423, 'pgp_locked'))).toMatchObject({ ok: false, reason: 'locked' })
    expect(await fetchDecryptedInfo(json(409, 'pgp_no_key'))).toMatchObject({ ok: false, reason: 'no_key' })
    expect(await fetchDecryptedInfo(json(422, 'pgp_decrypt_failed'))).toMatchObject({ ok: false, reason: 'failed' })
    expect(await fetchDecryptedInfo(async () => { throw new TypeError('offline') })).toMatchObject({ ok: false, reason: 'error' })
  })
})

const answer = (status: number, body: BodyInit, type: string) => async () =>
  new Response(body, { status, headers: { 'content-type': type } })
const json = (status: number, error: string) => answer(status, JSON.stringify({ error }), 'application/json')

describe('fetchDecryptedAttachment', () => {
  it('200: the plaintext blob, its name and its type', async () => {
    const r = await fetchDecryptedAttachment(answer(200, '%PDF-1.4', 'application/pdf'), 'report.pdf.gpg')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.filename).toBe('report.pdf')
    expect(r.contentType).toBe('application/pdf')
    expect(await r.blob.text()).toBe('%PDF-1.4')
  })
  it('423: locked (the modal asks for the passphrase)', async () => {
    expect(await fetchDecryptedAttachment(json(423, 'pgp_locked'), 'a.gpg')).toMatchObject({ ok: false, reason: 'locked' })
  })
  it('409, 422, 404 and other answers explain themselves', async () => {
    const noKey = await fetchDecryptedAttachment(json(409, 'pgp_no_key'), 'a.gpg')
    expect(noKey).toMatchObject({ ok: false, reason: 'no_key' })
    expect(!noKey.ok && noKey.message).toMatch(/Settings → PGP/)
    const failed = await fetchDecryptedAttachment(json(422, 'pgp_decrypt_failed'), 'a.gpg')
    expect(!failed.ok && failed.message).toMatch(/not encrypted to your key|damaged/)
    const gone = await fetchDecryptedAttachment(json(404, 'attachment_not_found'), 'a.gpg')
    expect(!gone.ok && gone.message).toMatch(/no longer on the server/)
    const other = await fetchDecryptedAttachment(json(500, 'boom'), 'a.gpg')
    expect(other).toMatchObject({ ok: false, reason: 'error' })
  })
  it('a network failure is an error result, not a throw', async () => {
    const r = await fetchDecryptedAttachment(async () => { throw new TypeError('Failed to fetch') }, 'a.gpg')
    expect(r).toMatchObject({ ok: false, reason: 'error' })
    expect(!r.ok && r.message).toMatch(/Failed to fetch/)
  })
})

describe('errors that name a key or GnuPG', () => {
  const err = (status: number, body: Record<string, unknown>) => answer(status, JSON.stringify(body), 'application/json')
  it('pgp_gnupg_available asks to use GnuPG, with the key IDs', async () => {
    const r = await fetchDecryptedInfo(err(409, { error: 'pgp_gnupg_available', keyIds: ['110AA9DAE4F8AF07'] }))
    expect(r).toMatchObject({ ok: false, reason: 'gnupg', keyIds: ['110AA9DAE4F8AF07'] })
  })
  it('pgp_wrong_key names the key the file is encrypted to', async () => {
    const r = await fetchDecryptedInfo(err(422, { error: 'pgp_wrong_key', keyIds: ['110AA9DAE4F8AF07'] }))
    expect(r).toMatchObject({ ok: false, reason: 'failed' })
    expect(!r.ok && r.message).toContain('110AA9DAE4F8AF07')
  })
  it('a 409 without a body is still "no key"', async () => {
    expect(await fetchDecryptedInfo(json(409, 'pgp_no_key'))).toMatchObject({ ok: false, reason: 'no_key' })
  })
})
