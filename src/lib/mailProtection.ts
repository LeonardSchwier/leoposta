import { pgpLookup, pgpSendProblem, pgpStatus, pgpUnlock, type PgpSendOptions } from './pgp'
import { smimeLookup, smimeSendProblem, smimeStatus, smimeUnlock } from './smime'

export type ProtectionMethod = 'pgp' | 'smime'

interface SendCheck { recipients: string[], account: string, scheduled: boolean }

interface Protection {
  keysName: string
  missingLabel: string
  lockedText: (account: string) => string
  signTitle: string
  encryptTitle: string
  lookup: (recipients: string[], account?: string | null) => Promise<{ missing: string[] }>
  unlock: (passphrase: string, account?: string | null) => Promise<void>
  check: (options: PgpSendOptions, send: SendCheck) => Promise<{ missing: string[], problem: string | null }>
}

function checkWith<S>(
  read: (account: string) => Promise<S>,
  lookup: Protection['lookup'],
  problemOf: (options: PgpSendOptions, status: S, missing: string[], context: { scheduled: boolean, accountEmail: string }) => string | null
): Protection['check'] {
  return async (options, { recipients, account, scheduled }) => {
    const status = await read(account)
    const missing = options.encrypt ? (await lookup(recipients, account)).missing : []
    return { missing, problem: problemOf(options, status, missing, { scheduled, accountEmail: account }) }
  }
}

export const PROTECTIONS: Record<ProtectionMethod, Protection> = {
  pgp: {
    keysName: 'PGP keys',
    missingLabel: 'No PGP key for',
    lockedText: (account) => `Your PGP key for ${account || 'this account'} is locked. Enter its passphrase to sign this message.`,
    signTitle: 'Sign with your PGP key (RFC 3156 PGP/MIME)',
    encryptTitle: "Encrypt to the recipients' PGP keys (and to your own, for Sent)",
    lookup: pgpLookup,
    unlock: pgpUnlock,
    check: checkWith(pgpStatus, pgpLookup, pgpSendProblem)
  },
  smime: {
    keysName: 'S/MIME certificates',
    missingLabel: 'No S/MIME certificate for',
    lockedText: (account) => `Your S/MIME key for ${account || 'this account'} is locked. Enter its passphrase to sign this message.`,
    signTitle: 'Sign with your S/MIME certificate',
    encryptTitle: "Encrypt to the recipients' S/MIME certificates (and to your own, for Sent). The subject stays readable.",
    lookup: smimeLookup,
    unlock: smimeUnlock,
    check: checkWith(smimeStatus, smimeLookup, smimeSendProblem)
  }
}

export const isLockedAnswer = (status: number, code: unknown) => status === 423 && (code === 'pgp_locked' || code === 'smime_locked')
