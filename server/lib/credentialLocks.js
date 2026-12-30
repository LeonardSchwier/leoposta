const sealed = new Map()

export const secretContext = (acct, field) => `${acct.id || acct.email}:${field}`
const key = (acct, field) => `${String(acct.email).toLowerCase()}:${secretContext(acct, field)}`

export const preservePassword = (acct, field) => sealed.set(key(acct, field), acct[field])
export const preservedPassword = (acct, field) => sealed.get(key(acct, field))
export const forgetPassword = (acct, field) => sealed.delete(key(acct, field))
export const isLocked = (acct, field) => !!acct && acct[field] === undefined && sealed.has(key(acct, field))
export const isMailLocked = (acct) => isLocked(acct, 'imapPass')
export const isSmtpLocked = (acct) => isLocked(acct, 'smtpPass')
export const isDavLocked = (acct) => isLocked(acct, 'davPass') || (!acct?.davPass && isMailLocked(acct))

export class LockedPassword extends Error {
  constructor(service) {
    super(`The ${service} password is locked. Enter it again in Preferences.`)
    this.code = 'password_locked'
    this.field = 'locked'
  }
}
