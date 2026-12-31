import contract from '../../docs/contracts/mail-signatures.json'
import { describe, it, expect } from 'vitest'
import { signatureVerdict } from '../lib/pgp'
import { imagesStayBlocked, smimeSendProblem, type SmimeStatus } from '../lib/smime'

const ERIKA = 'erika@example.test'
const good = { kind: 'smime' as const, signed: true, verified: true, signerAddresses: [ERIKA], subject: 'Erika Muster', issuer: 'Example Test Issuer', authority: 'Example Test Root', revocationChecked: true }

describe('S/MIME signature text', () => {
  for (const { checked, knownUnrevoked } of contract.smime) {
    it.each(contract.authors)(`labels From "$from" with local revocation lists checked=${checked}`, ({ mailbox, matches }) => {
      const status = { ...good, signerAddresses: [contract.signer], revocationChecked: checked }
      const verdict = signatureVerdict(status, mailbox ?? '')
      expect(verdict.trusted).toBe(matches && knownUnrevoked)
      if (!matches) expect(verdict.label).toContain('not the sender')
      else if (!knownUnrevoked) expect(verdict.label).toContain('revocation status unknown')
      else {
        expect(verdict.who).toContain(`Signed by ${contract.signer}.`)
        expect(verdict.who).toContain('Checked against local revocation lists.')
        const [subject, date, recipients] = contract.unsigned
        expect(verdict.who).toContain(`The ${subject}, ${date} and ${recipients} are unsigned.`)
      }
    })
  }

  it('is trusted only when verified for the sender, and says what was not checked', () => {
    const v = signatureVerdict(good, 'Erika@Example.test')
    expect(v.trusted).toBe(true)
    expect(v.label).toBe('✓ signature verified')
    expect(v.who).toBe('Signed by erika@example.test. Certificate of Erika Muster (erika@example.test), issued by Example Test Issuer, trusted through Example Test Root. Checked against local revocation lists. The subject, date and recipients are unsigned.')
  })

  it('does not trust an old cached positive result without a revocation check', () => {
    const expired = { ...good, revocationExpires: Date.now() - 1 }
    expect(signatureVerdict(expired, ERIKA).trusted).toBe(false)
    for (const revocationChecked of [undefined, false]) {
      const old = { ...good, revocationChecked, notChecked: ['revocation'] }
      const result = signatureVerdict(old, ERIKA)
      expect(result.trusted).toBe(false)
      expect(result.label).toContain('revocation status unknown')
    }
  })

  it('is never trusted for another, a missing or an unknown sender', () => {
    for (const from of ['max@example.test', '', undefined]) {
      const v = signatureVerdict(good, from)
      expect(v.trusted).toBe(false)
      expect(v.label).toContain('not the sender')
    }
  })

  it.each(['untrusted', 'address', 'expired', 'revoked', 'revocation_unknown', 'usage', 'weak_algorithm', 'no_certificate', 'outside_encryption', 'several_signers', 'no_signer', 'not_checked', 'something new', undefined])('reason %s is not called verified', (reason) => {
    const v = signatureVerdict({ ...good, verified: null, reason }, ERIKA)
    expect(v.trusted).toBe(false)
    expect(v.label).not.toMatch(/✓|signature verified/)
    expect(v.label).toMatch(/not verified|not the sender|not signed/)
  })

  it('an invalid signature is called invalid, also without a certificate', () => {
    expect(signatureVerdict({ kind: 'smime', signed: true, verified: false, signerAddresses: [] }, ERIKA)).toEqual({ trusted: false, label: '✕ signature invalid', who: '' })
  })

  it('images stay blocked only for decrypted S/MIME text without a trusted signature', () => {
    expect(imagesStayBlocked({ kind: 'smime', encrypted: true, decrypted: true }, false)).toBe(true)
    expect(imagesStayBlocked({ kind: 'smime', encrypted: true, decrypted: true }, true)).toBe(false)
    expect(imagesStayBlocked({ kind: 'smime', signed: true }, false)).toBe(false)
    expect(imagesStayBlocked({ encrypted: true, decrypted: true }, false)).toBe(false)
    expect(imagesStayBlocked(undefined, false)).toBe(false)
  })
})

describe('what stops an S/MIME send', () => {
  const ready: SmimeStatus = { account: ERIKA, hasCertificate: true, canSign: true, canEncrypt: true, unlocked: true, certificates: [] }
  const both = { sign: true, encrypt: true }
  it('names each problem, and nothing when all is well', () => {
    expect(smimeSendProblem(both, ready, [])).toBeNull()
    expect(smimeSendProblem({ sign: false, encrypt: false }, { ...ready, hasCertificate: false }, ['x'])).toBeNull()
    expect(smimeSendProblem(both, ready, [], { scheduled: true })).toMatch(/cannot be scheduled/)
    expect(smimeSendProblem(both, { ...ready, hasCertificate: false }, [], { accountEmail: ERIKA })).toMatch(/No S\/MIME certificate is set up for erika@example\.test/)
    expect(smimeSendProblem(both, { ...ready, canSign: false }, [])).toMatch(/can sign now: it is expired/)
    expect(smimeSendProblem({ sign: false, encrypt: true }, { ...ready, canEncrypt: false }, [])).toMatch(/can encrypt now/)
    expect(smimeSendProblem(both, ready, ['max@example.test'])).toMatch(/No valid S\/MIME certificate for max@example\.test/)
    expect(smimeSendProblem(both, { ...ready, unlocked: false }, [])).toBe('locked')
    expect(smimeSendProblem({ sign: false, encrypt: true }, { ...ready, unlocked: false }, [])).toBeNull()
  })
})
