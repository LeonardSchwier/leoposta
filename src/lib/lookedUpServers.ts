export interface Servers { imapHost: string, imapPort: string, imapTls: boolean, smtpHost: string, smtpPort: string, smtpTls: boolean }

export function withoutLookup(current: Servers, filled: Servers, before: Servers): Servers {
  const side = (host: 'imapHost' | 'smtpHost') => current[host] === filled[host]
  const imap = side('imapHost') ? before : current
  const smtp = side('smtpHost') ? before : current
  return { imapHost: imap.imapHost, imapPort: imap.imapPort, imapTls: imap.imapTls, smtpHost: smtp.smtpHost, smtpPort: smtp.smtpPort, smtpTls: smtp.smtpTls }
}
