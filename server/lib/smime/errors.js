const MESSAGES = {
  smime_unreadable: [422, 'This S/MIME data cannot be read'],
  smime_unsupported: [422, 'This S/MIME message uses a format or algorithm Leoposta does not support'],
  smime_too_large: [413, 'This S/MIME message is too large to be opened or created'],
  smime_timeout: [503, 'The S/MIME data took too long to process and was given up'],
  smime_busy: [503, 'Too many S/MIME messages are being processed. Try again in a moment'],
  smime_no_certificate: [409, 'No S/MIME certificate is set up for this account'],
  smime_wrong_certificate: [422, 'This message is encrypted for a certificate that is not set up in Leoposta'],
  smime_locked: [423, 'Your S/MIME key is locked'],
  smime_decrypt_failed: [422, 'This message could not be decrypted with your certificate'],
  smime_bad_file: [400, 'This is not a certificate file (PKCS#12, .p12 or .pfx)'],
  smime_bad_password: [400, 'Wrong password for this certificate file, or the file is damaged'],
  smime_old_file: [400, 'This file uses an outdated or unusual encryption. Export the certificate again and choose AES-256 (Windows: "AES256-SHA256")'],
  smime_no_key: [400, 'This file holds no private key with its certificate'],
  smime_key_type: [400, 'This key type is not supported. Use RSA with 2048 to 8192 bits, or an elliptic curve key (P-256, P-384, P-521)'],
  smime_bad_authority: [400, 'This is not the certificate of a root certificate authority'],
  smime_other_authority: [409, 'The confirmed fingerprint is not the one of this certificate'],
  smime_bad_crl: [400, 'Choose a current, complete, signed revocation list and its issuing CA certificate'],
  smime_old_crl: [409, 'A newer or conflicting revocation list for this issuer is already stored'],
  smime_account_gone: [409, 'This account was removed in the meantime'],
  bad_passphrase: [401, 'bad_passphrase']
}

export class SmimeError extends Error {
  constructor(code, message, extra = {}) {
    const [status, text] = MESSAGES[code] || [400, 'The S/MIME operation failed']
    super(message || text)
    this.name = 'SmimeError'
    this.code = code
    this.status = status
    Object.assign(this, extra)
  }
}
