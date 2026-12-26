import type { Signature } from './signature'

export interface AccountFormValues {
  editing: boolean
  name: string
  email: string
  loginName?: string
  smtpLoginName?: string
  imapHost: string
  imapPort: string
  imapTls: boolean
  smtpHost: string
  smtpPort: string
  smtpTls: boolean
  davUrl: string
  davUser: string
  davPass: string
  davPlainOk?: string
  password: string
  signature: Signature
}

export function accountSavePayload(v: AccountFormValues): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    verify: true,
    name: v.name.trim() || v.email.split('@')[0],
    email: v.email.trim(),
    imapHost: v.imapHost.trim(),
    imapPort: parseInt(v.imapPort, 10) || 993,
    imapTls: v.imapTls,
    smtpHost: v.smtpHost.trim(),
    smtpPort: parseInt(v.smtpPort, 10) || 465,
    smtpTls: v.smtpTls,
    davUrl: v.davUrl.trim(),
    davUser: v.davUser.trim(),
    signature: v.signature
  }
  const login = v.loginName?.trim() || v.email.trim()
  if (!v.editing) { payload.imapUser = login; payload.smtpUser = v.smtpLoginName?.trim() || login }
  if (v.davPlainOk) payload.davPlainOk = v.davPlainOk
  if (v.davPass) payload.davPass = v.davPass
  if (v.password) { payload.imapPass = v.password; payload.smtpPass = v.password }
  return payload
}
